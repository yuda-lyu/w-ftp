import fs from 'fs'
import assert from 'assert/strict'
import { mock } from 'node:test'
import w from 'wsemi'
import connKeeper from '../src/connKeeper.mjs'
import { prepareDirs, put, harness, rejected, resolved } from './lib/connTestKit.mjs'
import { genBytes, listDir, recorder, gate, signal, assertFile, catchUnhandled } from './lib/dlTestKit.mjs'


//SFTP下載之各結束路徑(開檔、取狀態、讀、寫、關檔、斷線、逾時)與其錯誤代碼(真實WFtp經假SFTP伺服器)
//規格: ①伺服器拒絕者code為SFTP狀態碼(數字), 本機寫入失敗者為Node之錯誤代碼(README〈Errors〉、規則R-MSG-02);
//  ②傳輸中斷線而尚無代碼者與其他傳輸失敗同形(Error, code為斷線之代碼; 與上傳相同), 已得代碼後才斷線者保留該代碼, 判定不依賴「ssh2之回呼」與「連線死因通知」之先後(README〈Connection lost〉);
//  ③每條路徑皆結束且恰一次, 目標之舊檔不動, 暫存區不留殘檔, 同一實例其後可再下載; ④大小不符即拒(規則R-DL-01)
describe('api-sftp-download-code', function() {

    let fdBase = './test/_tmp/api-sftp-download-code'

    //big, 10塊32768位元組加123位元組(ssh2對非OpenSSH伺服器把一塊拆為31952與816位元組兩個請求, 故攔截須以位移判斷屬於哪一塊)
    let nChunk = 32768
    let nBig = 10 * nChunk + 123
    let bufBig = genBytes(nBig, 1)

    //OLD, 目標既有之舊檔內容
    let OLD = 'OLD-content-must-stay'

    //TL, 懸置者以逾時訊息結束而與預期不符, 故取大於正常耗時甚多之值; TLS, 逾時案用
    let TL = 6000
    let TLS = 1500

    let msgCode = (code) => `ftpDownload: transfer failed (${code}), fpLocal is not changed`

    //isLost, 傳輸中斷線之錯誤: 固定訊息之Error, code為斷線之代碼, 原錯誤於errOrigin
    let isLost = (e, code) => {
        assert.ok(e instanceof Error, `須為Error(${typeof e}: ${String(e)})`)
        assert.deepEqual([e.message, e.code, e.errOrigin instanceof Error], [msgCode(code), code, true])
    }

    let msgSize = (n, nRemote) => `ftpDownload: downloaded size[${n}] does not match remote size[${nRemote}], fpLocal is not changed`

    let h = null
    let un = null
    let links = [] //本案各連線{ link, nOn }, nOn為尚未解除之死因監聽數

    beforeEach(function() {
        h = harness()
        un = catchUnhandled()
        links = []
        let real = connKeeper.genLink
        mock.method(connKeeper, 'genLink', (...args) => {
            let link = real(...args)
            let v = { link, nOn: 0 }
            let onDead = link.onDead
            link.onDead = (fn) => {
                v.nOn++
                let on = true
                let off = onDead(fn)
                return () => {
                    v.nOn -= on ? 1 : 0
                    on = false
                    off()
                }
            }
            links.push(v)
            return link
        })
    })

    afterEach(async function() {
        mock.restoreAll()
        un.stop()
        await h.cleanup()
    })

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    //setup, 遠端big.bin與本機舊檔big.bin, 伺服器之攔截於st.on為true時生效(失敗後關閉, 供同一實例再下載)
    let setup = async (name, { hooks = {}, content = bufBig, timeLimit = TL } = {}) => {
        let c = prepareDirs(fdBase, name)
        fs.writeFileSync(`${c.fdSrv}/big.bin`, content)
        put(c.fdLocal, 'big.bin', OLD)
        let st = { on: true, n: 0 }
        let hs = {}
        for (let k of Object.keys(hooks)) {
            if (k === 'attrs' || k === 'statSize') {
                hs[k] = (v, ...args) => st.on ? hooks[k](v, ...args) : v
                continue
            }
            hs[k] = (ctx) => {
                if (st.on) {
                    hooks[k](ctx, st)
                }
                else {
                    ctx.respond()
                }
            }
        }
        let srv = await h.sftpServer({ fdRoot: c.fdSrv, hooks: hs })
        let ftp = h.client('SFTP', srv.port, { timeLimit, fdDownloadTemp: c.fdTemp })
        await resolved(ftp.conn(), 'conn')
        let rec = recorder()
        let ps = [] //進度
        let t = { c, st, srv, ftp, rec, ps, fp: `${c.fdLocal}/big.bin`, content }
        t.download = () => ftp.download('big.bin', t.fp, (m) => ps.push(m.progress), { onTrace: rec.onTrace })
        t.nReq = (k) => srv.reqs.filter((v) => v.name === k).length
        t.link = () => links[links.length - 1].link
        return t
    }

    //ended, 傳輸恰結束一次, 死因監聽已解除, 無未處理之rejection
    let ended = (t, ev) => {
        assert.deepEqual(t.rec.evs.filter((v) => v.type === 'transfer'), [{ type: 'transfer', ...ev }])
        assert.deepEqual(links.map((v) => v.link.dead ? 0 : v.nOn), links.map(() => 0)) //連線仍活著時, 死因監聽須已解除
        assert.deepEqual(un.list, [])
    }

    //again, 同一實例再下載成功且內容逐位元組相同, 暫存區無殘檔
    let again = async (t) => {
        t.st.on = false
        mock.restoreAll()
        assert.equal(await resolved(t.ftp.download('big.bin', t.fp), '再下載'), 'ok')
        assertFile(t.fp, t.content, '再下載之內容')
        assert.deepEqual(listDir(t.c.fdTemp), [])
        assert.deepEqual(un.list, [])
    }

    //failed, 下載須失敗: exp為數字或代碼者為固定訊息之Error(code型別不變), 為固定字串者逐字相同; 舊檔不動、暫存區無殘檔、恰結束一次、同一實例可再下載
    //  nAccept為再下載後之累計連線數(1為沿用原連線, 2為已重新連線)
    let failed = async (t, exp, nAccept) => {
        let e = await rejected(t.download(), 'download', 10000)
        if (typeof exp === 'string' && /^ftpDownload/.test(exp)) {
            assert.equal(e, exp) //須為字串而非Error
        }
        else {
            assert.ok(e instanceof Error, `須為Error(${typeof e}: ${String(e)})`)
            assert.deepEqual([e.message, e.code], [msgCode(exp), exp])
            assert.ok(e.errOrigin instanceof Error, '原錯誤須置於errOrigin')
        }
        assertFile(t.fp, OLD, '舊檔不動')
        assert.deepEqual(listDir(t.c.fdTemp), [])
        ended(t, { ok: /^ftpDownload: downloaded size/.test(exp), late: false })
        if (nAccept > 1) {
            await resolved(new Promise((resolve) => t.link().onDead(resolve)), '連線死亡') //關閉遠端檔之請求不等回應, 故斷線可能於回報之後才發生
        }
        await again(t)
        assert.equal(t.srv.nAccept(), nAccept)
        return e
    }

    //ok, 下載須成功, 內容為content(未給為遠端檔全部)
    let ok = async (t, content = t.content) => {
        assert.equal(await resolved(t.download(), 'download', 10000), 'ok')
        assertFile(t.fp, content, '下載之內容')
        assert.deepEqual(listDir(t.c.fdTemp), [])
        ended(t, { ok: true, late: false })
        assert.deepEqual([t.nReq('OPEN'), t.nReq('CLOSE')], [1, 1]) //遠端檔已關閉
        assert.equal(t.srv.nAccept(), 1)
    }

    //hookPart, 對暫存檔(.part)之檔案描述子攔截fs.write與fs.writev; fn(real, args)自行回呼
    let hookPart = (fn) => {
        let fds = new Set()
        let open = fs.open
        let write = fs.write
        let writev = fs.writev
        mock.method(fs, 'open', (fp, ...args) => {
            let cb = args.pop()
            open(fp, ...args, (err, fd) => {
                if (!err && /\.part$/.test(String(fp))) {
                    fds.add(fd)
                }
                cb(err, fd)
            })
        })
        mock.method(fs, 'write', (fd, ...args) => fds.has(fd) ? fn(write, fd, args) : write(fd, ...args))
        mock.method(fs, 'writev', (fd, ...args) => fds.has(fd) ? fn(writev, fd, args) : writev(fd, ...args))
    }
    let errDisk = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC', errno: -4055, syscall: 'write' })
    let hookFull = () => hookPart((real, fd, args) => {
        setImmediate(() => args[args.length - 1](errDisk()))
    })

    describe('伺服器拒絕: code為SFTP狀態碼(數字), 沿用原連線', function() {

        for (let code of [2, 3, 4]) {
            it(`開檔失敗(${code})`, async function() {
                let t = await setup(`open-${code}`, { hooks: { OPEN: ({ fail }) => fail(code) } })
                await failed(t, code, 1)
                assert.deepEqual(t.ps, [])
            })
        }

        it('讀取失敗: 首塊即失敗(3)', async function() {
            let t = await setup('read-first', { hooks: { READ: ({ fail }) => fail(3) } })
            await failed(t, 3, 1)
            assert.equal(t.nReq('CLOSE'), 2) //首次與再下載各關閉恰一次(各塊皆失敗亦只結束一次)
        })

        it('讀取失敗: 其他塊已寫入後才失敗(4)', async function() {
            let t = await setup('read-mid', {
                hooks: {
                    READ: ({ offset, respond, fail }) => offset < 6 * nChunk ? respond() : fail(4),
                },
            })
            await failed(t, 4, 1)
            assert.equal(t.nReq('CLOSE'), 2)
        })

        it('關檔失敗(4): 資料雖已收齊仍視為失敗', async function() {
            let t = await setup('close-fail', { hooks: { CLOSE: ({ fail }) => fail(4) } })
            await failed(t, 4, 1)
        })

        it('錯誤無代碼而連線仍在: UNKNOWN', async function() {
            let t = await setup('no-code')
            mock.method(t.link().client.sftp, 'open', (fp, flags, cb) => {
                setImmediate(() => cb(new Error('unexpected reply')))
            })
            await failed(t, 'UNKNOWN', 1)
        })

    })

    describe('本機寫入失敗: code為Node之錯誤代碼, 沿用原連線', function() {

        it('暫存檔所在資料夾於開啟遠端檔後消失: ENOENT', async function() {
            let t = null
            t = await setup('local-gone', {
                hooks: {
                    OPEN: ({ respond }) => {
                        w.fsDeleteFolder(t.c.fdTemp)
                        respond()
                    },
                },
            })
            await failed(t, 'ENOENT', 1)
        })

        it('暫存檔不可寫入(唯讀): EPERM或EACCES', async function() {
            let t = null
            t = await setup('local-ro', {
                hooks: {
                    OPEN: ({ respond }) => {
                        for (let v of listDir(t.c.fdTemp)) {
                            fs.chmodSync(`${t.c.fdTemp}/${v}`, 0o444)
                        }
                        respond()
                    },
                },
            })
            await failed(t, process.platform === 'win32' ? 'EPERM' : 'EACCES', 1)
        })

        it('磁碟已滿: ENOSPC, 未寫入者不計入進度', async function() {
            let t = await setup('local-full')
            hookFull()
            await failed(t, 'ENOSPC', 1)
            assert.deepEqual(t.ps, [])
            assert.equal(t.nReq('CLOSE'), 2) //首次與再下載各關閉恰一次(寫入之回呼與其後之error事件只結束一次)
        })

        it('一次只寫入部分: 接續寫完, 內容逐位元組相同', async function() {
            let t = await setup('local-part')
            let write = fs.write
            let n = 0
            hookPart((real, fd, args) => {
                let cb = args[args.length - 1]
                if (n++ < 3) {
                    //fs.write之引數為(內容, 起點, 長度, 位移, 回呼), fs.writev為(內容陣列, 位移, 回呼); 皆只寫入首1000位元組
                    let [buf, off, pos] = args.length === 5 ? [args[0], args[1], args[3]] : [args[0][0], 0, args[1]]
                    write(fd, buf, off, 1000, pos, (err, nb) => cb(err, nb, args[0]))
                    return
                }
                real(fd, ...args)
            })
            await ok(t)
            assert.ok(n > 0, '須確有部分寫入')
        })

    })

    describe('遠端檔於傳輸中改變, 與回應不完整', function() {

        it('變短: 讀到檔尾即結束而以大小不符拒絕, 不逾時', async function() {
            let n = 4 * nChunk + 50
            let t = await setup('shrink', {
                hooks: {
                    READ: ({ offset, respond }) => respond(Math.max(0, Math.min(nChunk, n - offset))),
                },
            })
            await failed(t, msgSize(n, nBig), 1)
        })

        it('變短: 其後之塊先已讀得, 仍以大小不符拒絕', async function() {
            let sgTail = signal()
            let t = await setup('shrink-tail', {
                hooks: {
                    READ: ({ offset, respond }) => {
                        if (offset === 2 * nChunk) {
                            sgTail.wait().then(() => respond(0))
                            return
                        }
                        respond()
                        if (offset === 10 * nChunk) {
                            sgTail.fire()
                        }
                    },
                },
            })
            await failed(t, msgSize(2 * nChunk, nBig), 1)
        })

        it('變短: 檔尾之後各塊之回應於關檔時才到, 不受影響', async function() {
            let held = []
            let t = await setup('shrink-late', {
                hooks: {
                    READ: ({ offset, respond }) => {
                        if (offset >= 3 * nChunk) {
                            held.push(respond)
                            return
                        }
                        respond(offset >= 2 * nChunk ? 0 : undefined)
                    },
                    CLOSE: ({ respond }) => {
                        for (let f of held) {
                            f(1000)
                        }
                        respond()
                    },
                },
            })
            await failed(t, msgSize(2 * nChunk, nBig), 1)
            assert.ok(held.length > 0, '須確有遲到之回應')
        })

        it('變為空檔: 以大小不符拒絕', async function() {
            let t = await setup('shrink-0', { hooks: { READ: ({ respond }) => respond(0) } })
            await failed(t, msgSize(0, nBig), 1)
            assert.deepEqual(t.ps, []) //未寫入任何內容, 不通知進度
        })

        it('變長: 只取開始時之大小', async function() {
            let t = null
            t = await setup('grow', {
                hooks: {
                    READ: ({ respond }, st) => {
                        if (st.n++ === 0) {
                            fs.appendFileSync(`${t.c.fdSrv}/big.bin`, genBytes(3 * nChunk, 9))
                        }
                        respond()
                    },
                },
            })
            await ok(t)
        })

        it('變短而遠端關檔之請求不獲回應: 仍立即以大小不符拒絕, 不逾時', async function() {
            let t = await setup('shrink-close-stall', {
                hooks: {
                    READ: ({ offset, respond }) => respond(offset >= 2 * nChunk ? 0 : undefined),
                    CLOSE: () => {},
                },
            })
            await failed(t, msgSize(2 * nChunk, nBig), 1)
        })

        it('開檔時變長、讀取前縮回查詢時之大小: 讀得之大小與查詢時相同, 仍以大小不符拒絕', async function() {
            let t = null
            t = await setup('grow-shrink', {
                hooks: {
                    FSTAT: ({ respond }) => {
                        fs.appendFileSync(`${t.c.fdSrv}/big.bin`, genBytes(3 * nChunk, 9))
                        respond()
                    },
                    READ: ({ respond }, st) => {
                        if (st.n++ === 0) {
                            fs.truncateSync(`${t.c.fdSrv}/big.bin`, nBig)
                        }
                        respond()
                    },
                },
            })
            await failed(t, msgSize(nBig, nBig + 3 * nChunk), 1)
        })

        it('查詢後、開檔前變長: 以大小不符拒絕, 遠端關檔之請求不獲回應者亦同', async function() {
            for (let stall of [false, true]) {
                let t = null
                t = await setup(`grow-open-${stall}`, {
                    hooks: {
                        OPEN: ({ respond }) => {
                            fs.appendFileSync(`${t.c.fdSrv}/big.bin`, genBytes(nChunk, 9))
                            respond()
                        },
                        CLOSE: ({ respond }) => {
                            if (!stall) {
                                respond()
                            }
                        },
                    },
                })
                t.content = Buffer.concat([bufBig, genBytes(nChunk, 9)]) //其後再下載者為變長後之內容
                await failed(t, msgSize(nBig + nChunk, nBig), 1)
                links = []
            }
        })

        for (let [name, d] of [['少報', -100], ['多報', 100]]) {
            it(`查詢時${name}大小而與開檔後之大小不同: 以大小不符拒絕`, async function() {
                let t = await setup(`stat-${d}`, { hooks: { statSize: (v) => v + d } })
                await failed(t, msgSize(nBig, nBig + d), 1)
            })
        }

        it('一次只回部分資料: 接續讀完, 內容逐位元組相同', async function() {
            let t = await setup('short-read', {
                hooks: {
                    READ: ({ offset, len, respond }) => respond(offset === 3 * nChunk + 1000 ? len : Math.min(len, 1000 + (offset % 7) * 5000)),
                },
            })
            await ok(t)
            assert.equal(t.ps[t.ps.length - 1], 100)
        })

        it('一塊之回應超過所要求之長度: 只取所要求者, 內容逐位元組相同', async function() {
            let t = await setup('read-excess', {
                hooks: {
                    READ: ({ offset, len, send }) => send(Buffer.concat([bufBig.subarray(offset, offset + len), Buffer.alloc(10, 65)])),
                },
            })
            await ok(t)
        })

        it('開檔後之狀態查詢失敗: 以先前查得之大小照常下載', async function() {
            let t = await setup('fstat-fail', { hooks: { FSTAT: ({ fail }) => fail(4) } })
            await ok(t)
        })

        it('開檔後之狀態未帶大小: 以先前查得之大小照常下載, 不懸置', async function() {
            let t = await setup('fstat-nosize', { hooks: { FSTAT: ({ respond }) => respond({ mode: 0o100644, uid: 0, gid: 0, atime: 1, mtime: 1 }) } })
            await ok(t)
        })

        it('0位元組: 成功, 不通知進度', async function() {
            let t = await setup('empty', { content: Buffer.alloc(0) })
            await ok(t)
            assert.deepEqual([t.ps, t.nReq('READ')], [[], 0])
        })

        it('遠端為指向檔案之連結: 可下載(與isFile一致)', async function() {
            let t = await setup('link', { hooks: { attrs: (v, p, name) => name === 'LSTAT' ? { ...v, mode: 0o120777 } : v } })
            assert.equal(await resolved(t.ftp.isFile('big.bin'), 'isFile'), true)
            await ok(t)
        })

    })

    describe('傳輸中斷線而尚無代碼: 固定訊息之Error, 與回呼及死因通知之先後無關', function() {

        //ways, 斷線之方式與其先後; 死因通知為本套件之link.markDead, 回呼為ssh2對待回應請求之無代碼錯誤
        let ways = [
            { name: '整條連線關閉(死因先, 回呼後)', key: 'sock', act: ({ client }) => client.end(), code: 'CLOSED' },
            { name: '只關閉SFTP通道(回呼先, 死因後)', key: 'chan', act: ({ chan }) => chan.close(), code: 'CLOSED' },
            { name: '通道只送出結束通知(回呼先, 通道始終未關閉)', key: 'eof', act: ({ chan }) => chan.eof(), code: 'CLOSED' },
        ]
        for (let way of ways) {
            for (let stage of ['OPEN', 'FSTAT', 'READ', 'CLOSE']) {
                it(`${way.name}: 於${stage}`, async function() {
                    let t = await setup(`drop-${way.key}-${stage}`, {
                        hooks: {
                            [stage]: (ctx, st) => {
                                if (st.n++ === 0) {
                                    way.act(ctx)
                                }
                            },
                        },
                    })
                    await failed(t, way.code, 2)
                    await resolved(t.srv.waitClients(1), '中斷之連線須關閉, 不殘留', 5000)
                })
            }
        }

        it('死因先到而伺服器之狀態碼後到: 代碼為該死因', async function() {
            let t = null
            t = await setup('inject-dead-first', {
                hooks: {
                    READ: ({ fail }, st) => {
                        if (st.n++ === 0) {
                            t.link().markDead('ECONNRESET')
                            fail(4)
                        }
                    },
                },
            })
            await failed(t, 'ECONNRESET', 2)
        })

        it('資料皆已收齊、尚未寫完時通道結束(無待回應之請求可回呼): 不懸置', async function() {
            let sg = signal()
            let chan = null
            let t = await setup('eof-idle', {
                hooks: {
                    READ: (ctx, st) => {
                        chan = ctx.chan
                        ctx.respond()
                        st.n += Math.min(ctx.len, nBig - ctx.offset)
                        if (st.n === nBig) {
                            sg.fire()
                        }
                    },
                },
            })
            let first = true
            hookPart((real, fd, args) => {
                if (!first) {
                    real(fd, ...args)
                    return
                }
                //首塊之寫入延至全部資料已送達, 且其後之通道結束通知亦已到達
                first = false
                sg.wait().then(() => {
                    t.link().client.sftp.once('end', () => real(fd, ...args))
                    chan.eof()
                })
            })
            await failed(t, 'CLOSED', 2)
        })

        it('連線以死因TIMEOUT銷毀(同一連線上之他操作逾時時即如此): 代碼為TIMEOUT', async function() {
            let t = null
            t = await setup('by-timeout', {
                hooks: {
                    READ: (ctx, st) => {
                        if (st.n++ === 0) {
                            t.link().destroy('TIMEOUT')
                        }
                    },
                },
            })
            await failed(t, 'TIMEOUT', 2)
        })

        it('建立暫存檔後、開始傳輸前連線已關閉: 立即為傳輸中斷線, 不等timeLimit', async function() {
            let t = await setup('before-open')
            let on = t.rec.onTrace
            t.rec.onTrace = (ev) => {
                on(ev)
                if (ev.type === 'temp' && ev.act === 'create') {
                    t.link().destroy('CLOSED')
                }
            }
            await failed(t, 'CLOSED', 2)
            assert.deepEqual(t.rec.evs.filter((ev) => ev.type === 'timeout'), [])
        })

        it('開始傳輸前函式庫已清除SFTP通道而連線尚未得知中斷: 代碼為CLOSED, 舊檔不動', async function() {
            let t = await setup('no-channel')
            let on = t.rec.onTrace
            t.rec.onTrace = (ev) => {
                on(ev)
                if (ev.type === 'temp' && ev.act === 'create') {
                    t.link().client.sftp = undefined //比照函式庫於連線關閉時之處置
                }
            }
            let e = await rejected(t.download(), 'download')
            assert.deepEqual([e instanceof Error, e.message, e.code], [true, msgCode('CLOSED'), 'CLOSED'])
            assertFile(t.fp, OLD, '舊檔不動')
            assert.deepEqual(listDir(t.c.fdTemp), [])
        })

        it('下載中quit: 為傳輸中斷線, 其後conn可再下載', async function() {
            let sg = signal()
            let t = await setup('quit', { hooks: { READ: () => sg.fire() } })
            let p = rejected(t.download(), 'download')
            await sg.wait()
            await resolved(t.ftp.quit(), 'quit')
            isLost(await p, 'CLOSED')
            assertFile(t.fp, OLD, '舊檔不動')
            ended(t, { ok: false, late: false })
            await resolved(t.ftp.conn(), 'conn')
            await again(t)
        })

    })

    describe('已得代碼後才斷線: 保留該代碼', function() {

        it('伺服器回狀態碼(4)後, 於關檔時斷線', async function() {
            let t = await setup('code-then-drop', {
                hooks: {
                    READ: ({ fail }) => fail(4),
                    CLOSE: ({ client }) => client.end(),
                },
            })
            await failed(t, 4, 2)
        })

        it('伺服器回狀態碼(3)後隨即斷線', async function() {
            let t = await setup('code-and-drop', {
                hooks: {
                    OPEN: ({ client, fail }) => {
                        fail(3)
                        client.end()
                    },
                },
            })
            await failed(t, 3, 2)
        })

        it('本機寫入失敗(ENOSPC)後, 於關檔時斷線', async function() {
            let t = await setup('local-then-drop', { hooks: { CLOSE: ({ client }) => client.end() } })
            hookFull()
            await failed(t, 'ENOSPC', 2)
        })

        it('本機寫入失敗(ENOSPC)後隨即收到死因通知', async function() {
            let t = await setup('local-and-dead')
            hookPart((real, fd, args) => {
                args[args.length - 1](errDisk())
                setImmediate(() => t.link().destroy('ECONNRESET'))
            })
            await failed(t, 'ENOSPC', 2)
        })

    })

    describe('逾時銷毀與遲到之回應', function() {

        for (let stage of ['OPEN', 'FSTAT', 'READ', 'CLOSE']) {
            it(`伺服器於${stage}停滯: 逾時, 暫存檔清除, 同一實例可再下載`, async function() {
                let t = await setup(`stall-${stage}`, { hooks: { [stage]: () => {} }, timeLimit: TLS })
                assert.equal(await rejected(t.download(), 'download'), `ftpDownload timeout[${TLS}]`)
                await t.rec.wait((v) => v.type === 'temp' && v.act === 'remove') //逾時後傳輸結束才清除
                assertFile(t.fp, OLD, '舊檔不動')
                assert.deepEqual(listDir(t.c.fdTemp), [])
                ended(t, { ok: false, late: true })
                await again(t)
            })
        }

        it('已結束後開檔之回應才到: 不建立本機檔, 並關閉該遠端檔', async function() {
            let t = null
            let respond = null
            let sg = signal()
            t = await setup('late-open', {
                hooks: {
                    CLOSE: (ctx) => {
                        ctx.respond()
                        sg.fire()
                    },
                    OPEN: (ctx) => {
                        respond = ctx.respond
                        t.link().markDead('ECONNRESET') //只登記死因而不關閉連線, 使其後之回應仍可到達
                    },
                },
            })
            isLost(await rejected(t.download(), 'download'), 'ECONNRESET')
            await t.rec.wait((v) => v.type === 'temp' && v.act === 'remove')
            assert.equal(t.nReq('CLOSE'), 0)
            respond()
            await sg.wait() //未關閉該遠端檔者於此逾時
            assert.deepEqual(listDir(t.c.fdTemp), [])
            assertFile(t.fp, OLD, '舊檔不動')
            ended(t, { ok: false, late: false })
        })

        it('已結束後取狀態之回應才到: 不再送出讀取請求, 不建立本機檔', async function() {
            let respond = null
            let close = null
            let sg = signal()
            let t = await setup('late-fstat', {
                hooks: {
                    CLOSE: (ctx) => {
                        close = ctx.respond //伺服器之檔案須仍開啟才回得了狀態, 故延後關檔
                    },
                    FSTAT: (ctx) => {
                        respond = ctx.respond
                        sg.fire()
                    },
                },
            })
            let p = rejected(t.download(), 'download')
            await sg.wait()
            t.link().markDead('ECONNRESET')
            isLost(await p, 'ECONNRESET')
            await t.rec.wait((v) => v.type === 'temp' && v.act === 'remove')
            await resolved(links[0].link.client.realPath('.'), 'realPath') //往返一次後, 關檔之請求已送達
            respond()
            close()
            await resolved(links[0].link.client.realPath('.'), 'realPath')
            assert.deepEqual([t.ps, t.nReq('FSTAT'), t.nReq('READ'), t.nReq('CLOSE'), listDir(t.c.fdTemp)], [[], 1, 0, 1, []])
            ended(t, { ok: false, late: false })
        })

        it('已結束後讀取之回應才到: 不再送出請求、不再寫入、不再通知進度', async function() {
            let t = null
            let held = []
            let sg = signal()
            t = await setup('late-read', {
                hooks: {
                    READ: (ctx) => {
                        held.push(ctx)
                        if (held.length === 10) {
                            sg.fire()
                        }
                    },
                },
            })
            let p = rejected(t.download(), 'download')
            await sg.wait()
            t.link().markDead('ECONNRESET')
            isLost(await p, 'ECONNRESET')
            await t.rec.wait((v) => v.type === 'temp' && v.act === 'remove')
            let n = held.length
            for (let ctx of held) {
                ctx.respond(1000) //只回部分者, 未結束時會續讀該塊其餘部分
            }
            //以同一連線上其後之請求往返為界: 首次往返後此前之回應皆已處理完, 其間若另送出請求必早於第二次往返
            await resolved(links[0].link.client.realPath('.'), 'realPath')
            await resolved(links[0].link.client.realPath('.'), 'realPath')
            assert.deepEqual([t.ps, t.nReq('READ'), t.nReq('CLOSE'), listDir(t.c.fdTemp)], [[], n, 1, []])
            ended(t, { ok: false, late: false })
        })

    })

    describe('並行讀取與進度', function() {

        it('回應次序顛倒: 內容逐位元組相同, 進度遞增且末次為100', async function() {
            let held = []
            let t = await setup('reverse', {
                hooks: {
                    READ: ({ respond }, st) => {
                        st.n++
                        if (st.n > 10) {
                            respond()
                            return
                        }
                        held.push(respond)
                        if (st.n === 10) {
                            for (let f of held.reverse()) {
                                f()
                            }
                        }
                    },
                },
            })
            await ok(t)
            assert.deepEqual(t.ps, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => i * nChunk / nBig * 100).concat([100]))
        })

        it('未寫入本機之塊至多64塊: 首塊未到時不再要求其後之塊, 到後續完', async function() {
            let n = 100 * nChunk
            let g = gate()
            let sg = signal()
            let blocks = new Set()
            let t = await setup('window', {
                content: genBytes(n, 3),
                hooks: {
                    READ: ({ offset, len, respond }) => {
                        blocks.add(Math.floor(offset / nChunk))
                        if (offset === 0) {
                            g.wait().then(() => respond())
                            return
                        }
                        respond()
                        if (offset + len === 64 * nChunk) {
                            sg.fire()
                        }
                    },
                },
            })
            let p = ok(t)
            p.catch(() => {}) //下列斷言先失敗時, 不另成未處理之rejection
            await sg.wait()
            await resolved(links[0].link.client.realPath('.'), 'realPath') //此前之回應皆已處理完
            await resolved(links[0].link.client.realPath('.'), 'realPath') //其間若另送出讀取請求, 必早於此請求
            assert.equal(blocks.size, 64)
            g.open()
            await p
        })

    })

    it('syncToLocal: 傳輸失敗之錯誤與download相同, 其後可再同步', async function() {
        let t = await setup('sync', { hooks: { OPEN: ({ fail }) => fail(3) } })
        let fd = `${t.c.fd}/sync`
        let e = await rejected(t.ftp.syncToLocal('.', fd, null, { onTrace: t.rec.onTrace }), 'syncToLocal')
        assert.ok(e instanceof Error, `須為Error(${typeof e}: ${String(e)})`)
        assert.deepEqual([e.message, e.code], [msgCode(3), 3])
        assert.deepEqual([listDir(fd), listDir(t.c.fdTemp)], [[], []])
        ended(t, { ok: false, late: false })
        t.st.on = false
        await resolved(t.ftp.syncToLocal('.', fd), 'syncToLocal')
        assertFile(`${fd}/big.bin`, bufBig, '再同步之內容')
    })

    it('syncToLocal: 傳輸中斷線與download同形, 其後可再同步', async function() {
        let t = await setup('sync-drop', { hooks: { READ: ({ chan }, st) => st.n++ === 0 && chan.close() } })
        let fd = `${t.c.fd}/sync`
        isLost(await rejected(t.ftp.syncToLocal('.', fd, null, { onTrace: t.rec.onTrace }), 'syncToLocal'), 'CLOSED')
        ended(t, { ok: false, late: false })
        t.st.on = false
        await resolved(t.ftp.syncToLocal('.', fd), 'syncToLocal')
        assertFile(`${fd}/big.bin`, bufBig, '再同步之內容')
    })

})
