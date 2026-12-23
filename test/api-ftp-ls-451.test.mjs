import fs from 'fs'
import net from 'net'
import assert from 'assert'
import w from 'wsemi'
import { recorder, gate, signal, settleWithin } from './lib/dlTestKit.mjs'
import { prepareDirs, put, tree, harness, rejected, resolved } from './lib/connTestKit.mjs'


//FTP列舉之451(規則R-LS-01): jsftp於清單為空時自行造出code 451之錯誤, 與伺服器回應之451(處理中止)同碼; 前者為空資料夾, 後者一律拒絕(含傳輸開始後才回應者);
//  傳輸開始後以其他錯誤碼(425、426、550等)結束者同此
describe('api-ftp-ls-451', function() {

    let fdBase = './test/_tmp/api-ftp-ls-451'
    let TL = 15000
    let line = '-rw-r--r-- 1 ftp ftp 5 Jan 01 00:00 a.txt\r\n'
    let h = null

    beforeEach(function() {
        h = harness()
    })

    afterEach(async function() {
        await h.cleanup()
    })

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    //connected, CMD回傳true者已接手, 否則STAT一律回502使客戶端改用LIST
    let connected = async (name, { CMD = () => false, LIST = undefined, stat = false } = {}, optClient = {}) => {
        let c = prepareDirs(fdBase, name)
        let hooks = {
            CMD: (ctx) => {
                if (CMD(ctx) === true) {
                    return true
                }
                if (!stat && ctx.cmd === 'STAT') {
                    ctx.reply('502 command not implemented')
                    return true
                }
                return false
            },
            LIST,
        }
        let srv = await h.ftpServer({ fdRoot: c.fdSrv, hooks })
        let ftp = h.client('FTP', srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp, ...optClient })
        await resolved(ftp.conn(), 'conn')
        return { c, srv, ftp }
    }

    //endData, 送出內容後關閉數據連線, 待其關閉後resolve
    let endData = async (ctx, text = '') => {
        let ds = await ctx.waitDs()
        await new Promise((resolve) => {
            ds.once('close', resolve)
            ds.end(text)
        })
        ctx.closeDsrv()
    }

    //checkCode, 伺服器回應之錯誤碼: Error, 訊息固定, code為該回應碼
    let checkCode = (e, code, label) => {
        assert.ok(e instanceof Error, label)
        assert.strict.deepEqual([e.message, e.code], [`ftpLs: the server request failed (${code})`, code], label)
    }
    let check451 = (e, label) => checkCode(e, 451, label)

    let r451 = '451 requested action aborted: local error in processing'

    //perPasv, 為每次PASV各開一個數據連線並依序供其後之LIST使用(假伺服器原版只保留最後一次PASV者), 各LIST依序處理完才處理下一個; getText(k)與getReply(k)為第k個LIST之清單與最終回應
    let perPasv = (getText, getReply) => {
        let dss = []
        let n = 0
        let prev = Promise.resolve()
        return ({ cmd, reply }) => {
            if (cmd === 'PASV') {
                let dsrv = net.createServer()
                h.track(() => dsrv.close())
                dss.push(new Promise((resolve) => {
                    dsrv.once('connection', (ds) => {
                        ds.on('error', () => {})
                        dsrv.close()
                        resolve(ds)
                    })
                }))
                dsrv.listen(0, '127.0.0.1', () => {
                    let p = dsrv.address().port
                    reply(`227 ok (127,0,0,1,${Math.floor(p / 256)},${p % 256})`)
                })
                return true
            }
            if (cmd === 'LIST') {
                let k = n++
                prev = prev.then(async () => {
                    reply('150 ok')
                    await endData({ waitDs: () => dss[k], closeDsrv: () => {} }, getText(k))
                    reply(getReply(k))
                })
                return true
            }
            return false
        }
    }

    //refuse, 各種由伺服器回應451之時點
    let refuse = {
        'STAT回451': { CMD: ({ cmd, reply }) => cmd === 'STAT' && (reply(r451), true) },
        'PASV回451': { CMD: ({ cmd, reply }) => cmd === 'PASV' && (reply(r451), true) },
        'LIST直接回451': { LIST: ({ reply }) => reply(r451) },
        '數據連線關閉後LIST才回451, 未曾回150': {
            LIST: async (ctx) => {
                await endData(ctx)
                ctx.reply(r451)
            }
        },
        '回150後清單為空, 數據連線關閉後回451': {
            LIST: async (ctx) => {
                ctx.reply('150 ok')
                await endData(ctx)
                ctx.reply(r451)
            }
        },
        '回150後已送出部分清單, 數據連線關閉後回451': {
            LIST: async (ctx) => {
                ctx.reply('150 ok')
                await endData(ctx, line)
                ctx.reply(r451)
            }
        },
        '回150後先回451才關閉數據連線': {
            LIST: async (ctx) => {
                ctx.reply('150 ok')
                await ctx.waitDs()
                ctx.reply(r451)
                await endData(ctx, line)
            }
        },
    }

    describe('伺服器回應之451一律拒絕', function() {

        for (let [i, name] of Object.keys(refuse).entries()) {
            it(`ls: ${name}; 連線仍可用`, async function() {
                let { srv, ftp } = await connected(`refuse-${i}`, refuse[name])
                check451(await rejected(ftp.ls('.'), name), name)
                assert.strict.deepEqual((await resolved(ftp.pwd(), 'pwd')).code, 257)
                assert.strict.deepEqual(srv.nAccept(), 1)
            })
        }

        //遞迴列舉與兩個同步函數: 根層與子資料夾之451皆使同步拒絕, 不得當成空資料夾而少傳或重傳
        for (let where of ['r', 'r/sub']) {
            for (let how of ['STAT', 'LIST']) {
                it(`syncToLocal與syncToRemote: ${where === 'r' ? '根層' : '子資料夾'}以${how}列舉得451, 拒絕且不傳輸任何檔案`, async function() {
                    let isAt = (p) => p.replace(/^\.\//, '').replace(/\/+$/, '') === where
                    let hit = 0
                    let opts = {}
                    opts.STAT = {
                        stat: true,
                        CMD: ({ cmd, arg, reply }) => cmd === 'STAT' && isAt(arg) && (hit++, reply(r451), true),
                    }
                    opts.LIST = {
                        LIST: async (ctx) => {
                            ctx.reply('150 ok')
                            await endData(ctx, isAt(ctx.path) ? '' : ctx.text)
                            hit += isAt(ctx.path) ? 1 : 0
                            ctx.reply(isAt(ctx.path) ? r451 : '226 done')
                        }
                    }
                    let { c, srv, ftp } = await connected(`sync-${where.length}-${how}`, opts[how])
                    put(c.fdSrv, 'r/a.txt', 'abc')
                    put(c.fdSrv, 'r/sub/b.txt', 'defg')
                    put(c.fdLocal, 'up/a.txt', 'NEW-A')
                    put(c.fdLocal, 'up/sub/b.txt', 'NEW-B')
                    let files = () => tree(c.fd).filter((v) => !v.endsWith('/')) //本機目標資料夾於列舉前即建立, 只比對檔案
                    let before = files()
                    check451(await rejected(ftp.syncToLocal('./r', `${c.fdLocal}/down`), 'syncToLocal'), 'syncToLocal')
                    check451(await rejected(ftp.syncToRemote(`${c.fdLocal}/up`, './r'), 'syncToRemote'), 'syncToRemote')
                    assert.strict.deepEqual(hit, 2)
                    assert.strict.deepEqual(srv.cmds.filter((v) => /^(RETR|STOR|RNTO|DELE)/i.test(v)), [])
                    assert.strict.deepEqual(files(), before)
                })
            }
        }

    })

    //傳輸開始後以451以外之錯誤碼結束: 清單不完整, 與451同樣拒絕; 當成功者, syncToLocal會漏檔而回報成功
    describe('其他錯誤碼結束之列舉一律拒絕', function() {

        for (let code of [425, 426, 452, 550]) {
            for (let [name, text] of [['清單為空', ''], ['已送出部分清單', line]]) {
                it(`ls: 回150後${name}, 數據連線關閉後回${code}; 連線仍可用`, async function() {
                    let { srv, ftp } = await connected(`code-${code}-${text.length}`, {
                        LIST: async (ctx) => {
                            ctx.reply('150 ok')
                            await endData(ctx, text)
                            ctx.reply(`${code} failed`)
                        }
                    })
                    checkCode(await rejected(ftp.ls('.'), name), code, name)
                    assert.strict.deepEqual((await resolved(ftp.pwd(), 'pwd')).code, 257)
                    assert.strict.deepEqual(srv.nAccept(), 1)
                })
            }
        }

        it('ls: 回150後先回426才關閉數據連線, 仍拒絕', async function() {
            let { ftp } = await connected('code-early', {
                LIST: async (ctx) => {
                    ctx.reply('150 ok')
                    await ctx.waitDs()
                    ctx.reply('426 aborted')
                    await endData(ctx, line)
                }
            })
            checkCode(await rejected(ftp.ls('.'), 'ls'), 426, 'ls')
        })

        it('ls: 未回150, 數據連線先關閉而後直接回550, 不得當成空資料夾', async function() {
            let { ftp } = await connected('code-direct', {
                LIST: async (ctx) => {
                    await endData(ctx)
                    ctx.reply('550 permission denied')
                }
            })
            checkCode(await rejected(ftp.ls('.'), 'ls'), 550, 'ls')
        })

        for (let where of ['r', 'r/sub']) {
            for (let code of [425, 426, 550]) {
                it(`syncToLocal與syncToRemote: ${where === 'r' ? '根層' : '子資料夾'}之列舉傳輸開始後以${code}結束, 拒絕且不傳輸任何檔案`, async function() {
                    let isAt = (p) => p.replace(/^\.\//, '').replace(/\/+$/, '') === where
                    let { c, srv, ftp } = await connected(`sync-${where.length}-${code}`, {
                        LIST: async (ctx) => {
                            ctx.reply('150 ok')
                            //出錯之層只送出第一列, 供確認部分清單不被當成完整
                            await endData(ctx, isAt(ctx.path) ? `${ctx.text.split('\r\n')[0]}\r\n` : ctx.text)
                            ctx.reply(isAt(ctx.path) ? `${code} failed` : '226 done')
                        }
                    })
                    put(c.fdSrv, 'r/a.txt', 'abc')
                    put(c.fdSrv, 'r/sub/b.txt', 'defg')
                    put(c.fdSrv, 'r/sub/c.txt', 'hijkl')
                    put(c.fdLocal, 'up/a.txt', 'NEW-A')
                    put(c.fdLocal, 'up/sub/b.txt', 'NEW-B')
                    let files = () => tree(c.fd).filter((v) => !v.endsWith('/'))
                    let before = files()
                    checkCode(await rejected(ftp.syncToLocal('./r', `${c.fdLocal}/down`), 'syncToLocal'), code, 'syncToLocal')
                    checkCode(await rejected(ftp.syncToRemote(`${c.fdLocal}/up`, './r'), 'syncToRemote'), code, 'syncToRemote')
                    assert.strict.deepEqual(srv.cmds.filter((v) => /^(RETR|STOR|RNTO|DELE)/i.test(v)), [])
                    assert.strict.deepEqual(files(), before)
                })
            }
        }

    })

    describe('非伺服器之錯誤碼者照舊', function() {

        it('空資料夾(jsftp自行造出之451): 回傳[], 伺服器以226或250結束皆同', async function() {
            let n = 0
            let codes = ['226 done', '250 done']
            let { ftp } = await connected('empty', {
                LIST: async (ctx) => {
                    ctx.reply('150 ok')
                    await endData(ctx)
                    ctx.reply(codes[n++])
                }
            })
            for (let code of codes) {
                assert.strict.deepEqual(await resolved(ftp.ls('.'), code), [], code)
            }
            assert.strict.deepEqual((await resolved(ftp.pwd(), 'pwd')).code, 257)
        })

        //有些伺服器於空資料夾不送150即以226結束
        it('空資料夾而未回150即以226結束: 先前已列舉過者仍回傳[], 連線仍可用', async function() {
            let n = 0
            let { srv, ftp } = await connected('direct-226', {
                LIST: async (ctx) => {
                    if (n++ === 0) {
                        ctx.reply('150 ok')
                        await endData(ctx, line)
                        ctx.reply('226 done')
                        return
                    }
                    await endData(ctx)
                    ctx.reply('226 no files')
                }
            })
            assert.strict.deepEqual((await resolved(ftp.ls('.'), 'ls1')).map((v) => v.name), ['a.txt'])
            assert.strict.deepEqual(await resolved(ftp.ls('.'), 'ls2'), [])
            assert.strict.deepEqual((await resolved(ftp.pwd(), 'pwd')).code, 257)
            assert.strict.deepEqual(srv.nAccept(), 1)
        })

        //下載之226於佇列無其他指令時抵達者, jsftp略過其後LIST之第一個226(原有行為)
        for (let first of ['數據連線先關閉', '先回226']) {
            it(`空資料夾而未回150即以226結束(${first}), 且先前已下載過: 回傳[], 不等到逾時`, async function() {
                let { c, ftp } = await connected(`direct-226-dl-${first === '先回226'}`, {
                    LIST: async (ctx) => {
                        if (first === '先回226') {
                            await ctx.waitDs()
                            ctx.reply('226 no files')
                        }
                        await endData(ctx)
                        if (first !== '先回226') {
                            ctx.reply('226 no files')
                        }
                    }
                })
                put(c.fdSrv, 'a.txt', 'abc')
                await resolved(ftp.download('./a.txt', `${c.fdLocal}/a.txt`), 'download')
                assert.strict.deepEqual(await resolved(ftp.ls('.'), 'ls'), [])
            })
        }

        it('以LIST列舉: 名稱、大小與是否資料夾照伺服器清單; 遞迴同步取得子資料夾之檔', async function() {
            let { c, ftp } = await connected('normal')
            put(c.fdSrv, 'r/a.txt', 'abc')
            put(c.fdSrv, 'r/sub/b.txt', 'defg')
            fs.mkdirSync(`${c.fdSrv}/r/empty`)
            let rs = await resolved(ftp.ls('./r'), 'ls')
            assert.strict.deepEqual(rs.map((v) => [v.name, v.isFolder]).sort(), [['a.txt', false], ['empty', true], ['sub', true]])
            assert.strict.deepEqual(rs.find((v) => v.name === 'a.txt').size, 3)
            let r = await resolved(ftp.syncToLocal('./r', `${c.fdLocal}/down`), 'syncToLocal')
            assert.strict.deepEqual(r.num, 2)
            assert.strict.deepEqual(fs.readFileSync(`${c.fdLocal}/down/sub/b.txt`, 'utf8'), 'defg')
        })

        it('待伺服器之最終回應才回傳; 期間其他指令之回應不當作列舉之結果', async function() {
            let [begun, answered, sent, g] = [signal(), gate(), signal(), gate()]
            let { srv, ftp } = await connected('wait-final', {
                LIST: async (ctx) => {
                    ctx.reply('150 ok')
                    begun.fire()
                    await answered.wait()
                    await endData(ctx)
                    sent.fire()
                    await g.wait()
                    ctx.reply(r451)
                }
            })
            let p = ftp.ls('.')
            let pe = rejected(p, 'ls')
            await begun.wait()
            assert.strict.deepEqual((await resolved(ftp.pwd(), 'pwd')).code, 257) //此伺服器於傳輸中即回應其他指令
            answered.open()
            await sent.wait()
            assert.strict.deepEqual((await settleWithin(p, 200)).settled, false, '最終回應前不得結束')
            g.open()
            check451(await pe, 'ls')
            assert.strict.deepEqual(srv.nAccept(), 1)
        })

        it('最終回應451先於數據連線關閉: 其後其他指令之250不取代之', async function() {
            let [replied, answered] = [signal(), gate()]
            let { ftp } = await connected('keep-final', {
                LIST: async (ctx) => {
                    ctx.reply('150 ok')
                    await ctx.waitDs()
                    ctx.reply(r451)
                    replied.fire()
                    await answered.wait()
                    await endData(ctx, line)
                }
            })
            let pe = rejected(ftp.ls('.'), 'ls')
            await replied.wait()
            await settleWithin(ftp.isFolder('.'), 8000) //MLST回250; 只供產生回應, 不驗其結果
            answered.open()
            check451(await pe, 'ls')
        })

        it('併發列舉同一路徑(指令文字相同): 各取自己之清單與最終回應', async function() {
            let CMD = perPasv((k) => k === 0 ? '' : line, (k) => k === 1 ? r451 : '226 done')
            let { ftp } = await connected('concurrent', { CMD })
            await resolved(ftp.isFile('./x'), '先完成登入')
            let ps = [ftp.ls('.'), ftp.ls('.')]
            let [a, b] = await Promise.all(ps.map((p) => settleWithin(p, 8000)))
            assert.strict.deepEqual([a.ok, a.value], [true, []])
            assert.strict.deepEqual([b.settled, b.ok], [true, false])
            check451(b.err, 'b')
            assert.strict.deepEqual((await resolved(ftp.ls('.'), 'c')).map((v) => v.name), ['a.txt'])
        })

        it('同一連線併發12個列舉: 各得其清單, 不出現MaxListenersExceededWarning', async function() {
            let warns = []
            let onWarn = (w) => warns.push(w.name)
            process.on('warning', onWarn)
            h.track(() => process.removeListener('warning', onWarn))
            let name = (k) => `f${k}.txt`
            let { ftp } = await connected('concurrent-many', { CMD: perPasv((k) => line.replace('a.txt', name(k)), () => '226 done') })
            await resolved(ftp.isFile('./x'), '先完成登入')
            let rs = await Promise.all(Array.from({ length: 12 }, (v, k) => resolved(ftp.ls('.'), `ls${k}`)))
            assert.strict.deepEqual(rs.map((v) => v.map((f) => f.name)), rs.map((v, k) => [name(k)]))
            await new Promise((resolve) => setImmediate(resolve)) //警告於下一個tick發出
            assert.strict.deepEqual(warns.filter((v) => v === 'MaxListenersExceededWarning'), [])
        })

        it('伺服器不送最終回應: 依timeLimit逾時reject並銷毀該連線, 其後操作重新連線', async function() {
            let on = true
            let { srv, ftp } = await connected('no-final', {
                LIST: async (ctx) => {
                    ctx.reply('150 ok')
                    await endData(ctx, line)
                    if (!on) {
                        ctx.reply('226 done')
                    }
                }
            }, { timeLimit: 1000 })
            let rec = recorder()
            assert.strict.deepEqual(await rejected(ftp.ls('.', { onTrace: rec.onTrace }), 'ls'), 'ftpLs timeout[1000]')
            assert.strict.deepEqual(rec.evs, [{ type: 'timeout', timeLimit: 1000, stage: 'ls' }])
            await resolved(srv.waitControls(0), '連線須關閉')
            on = false
            assert.strict.deepEqual((await resolved(ftp.ls('.'), 'ls2')).map((v) => v.name), ['a.txt'])
            assert.strict.deepEqual(srv.nAccept(), 2)
        })

    })

})
