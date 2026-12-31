import fs from 'fs'
import crypto from 'crypto'
import assert from 'assert/strict'
import { recorder, signal, gate, genBytes } from './lib/dlTestKit.mjs'
import { prepareDirs, put, tree, harness, rejected, resolved } from './lib/connTestKit.mjs'
import w from 'wsemi'


//FTP同一實例之操作依呼叫先後逐一執行(規則R-CN-08): 並行呼叫不得使內容錯置而回報成功; 以假FTP伺服器重現
describe('api-ftp-queue', function() {

    let fdBase = './test/_tmp/api-ftp-queue'
    let notInit = `FTP has not been initialized. please use 'conn' to construct FTP`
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

    //connected, 啟動假伺服器並建立已conn之實例(p為協定)
    let connected = async (name, { server = {}, client = {}, p = 'FTP' } = {}) => {
        let c = prepareDirs(fdBase, name)
        let srv = await (p === 'FTP' ? h.ftpServer : h.sftpServer)({ fdRoot: c.fdSrv, ...server })
        let ftp = h.client(p, srv.port, { timeLimit: 10000, fdDownloadTemp: c.fdTemp, ...client })
        await resolved(ftp.conn(), 'conn')
        return { c, srv, ftp }
    }

    //hash, 檔案內容之雜湊(不直接比對大物件)
    let hash = (b) => crypto.createHash('sha256').update(b).digest('hex')

    //wrongs, 回報成功而內容不符、或被拒絕者之數目
    let wrongs = (rs, fpOf, expected) => rs.filter((r, i) => r.status !== 'fulfilled' || hash(fs.readFileSync(fpOf(i))) !== hash(expected[i])).length

    //sendOnly, RETR之攔截函數: 送完內容即關閉數據連線, 不送最終回應
    let sendOnly = async ({ data, reply, waitDs }) => {
        reply('150 ok')
        let ds = await waitDs()
        ds.end(data)
    }

    //kSize, nFile, nRound: 各檔大小相同而內容相異
    let kSize = 4096
    let nFile = 6
    let nRound = 30

    it(`同一實例並行上傳${nFile}檔(大小相同而內容相異, 半數已有舊檔)重複${nRound}輪: 每檔內容正確, 遠端無殘留`, async function() {
        let { c, ftp } = await connected('up')
        let bad = 0
        for (let n = 0; n < nRound; n++) {
            let bs = Array.from({ length: nFile }, (v, i) => genBytes(kSize, n * nFile + i))
            bs.forEach((b, i) => {
                fs.writeFileSync(`${c.fdLocal}/${i}.bin`, b)
                fs.rmSync(`${c.fdSrv}/${i}.bin`, { force: true })
                if (i % 2 === 0) {
                    fs.writeFileSync(`${c.fdSrv}/${i}.bin`, genBytes(kSize, 9000 + i))
                }
            })
            let rs = await resolved(Promise.allSettled(bs.map((b, i) => ftp.upload(`${c.fdLocal}/${i}.bin`, `./${i}.bin`))), 'upload', 30000)
            bad += wrongs(rs, (i) => `${c.fdSrv}/${i}.bin`, bs)
        }
        assert.deepEqual(bad, 0)
        assert.deepEqual(tree(c.fdSrv), Array.from({ length: nFile }, (v, i) => `${i}.bin`))
    })

    it(`同一實例並行下載${nFile}檔(大小相同而內容相異, 半數已有舊檔)重複${nRound}輪: 每檔內容正確`, async function() {
        let { c, ftp } = await connected('down')
        let bad = 0
        for (let n = 0; n < nRound; n++) {
            let bs = Array.from({ length: nFile }, (v, i) => genBytes(kSize, n * nFile + i))
            bs.forEach((b, i) => {
                fs.writeFileSync(`${c.fdSrv}/${i}.bin`, b)
                fs.rmSync(`${c.fdLocal}/${i}.bin`, { force: true })
                if (i % 2 === 0) {
                    fs.writeFileSync(`${c.fdLocal}/${i}.bin`, genBytes(kSize, 9000 + i))
                }
            })
            let rs = await resolved(Promise.allSettled(bs.map((b, i) => ftp.download(`./${i}.bin`, `${c.fdLocal}/${i}.bin`))), 'download', 30000)
            bad += wrongs(rs, (i) => `${c.fdLocal}/${i}.bin`, bs)
        }
        assert.deepEqual(bad, 0)
    })

    it('各種操作不待前者完成即呼叫: 依呼叫先後生效, 一個操作之指令不夾入另一個操作之指令', async function() {
        let { c, srv, ftp } = await connected('mixed')
        put(c.fdSrv, 'sub/a.txt', 'SUB')
        put(c.fdSrv, 'a.txt', 'ROOT')
        fs.writeFileSync(`${c.fdLocal}/n.txt`, 'NEW')
        await resolved(ftp.pwd(), 'login')
        let n0 = srv.cmds.length
        let rs = await resolved(Promise.all([
            ftp.download('./a.txt', `${c.fdLocal}/1.txt`),
            ftp.cwd('sub'),
            ftp.download('./a.txt', `${c.fdLocal}/2.txt`),
            ftp.upload(`${c.fdLocal}/n.txt`, './n.txt'),
            ftp.ls('.'),
            ftp.mkdir('./d/x'),
            ftp.isFolder('./d'),
            ftp.stat('./n.txt'),
            ftp.pwd(),
        ]), 'all')
        assert.deepEqual(fs.readFileSync(`${c.fdLocal}/1.txt`, 'utf8'), 'ROOT')
        assert.deepEqual(fs.readFileSync(`${c.fdLocal}/2.txt`, 'utf8'), 'SUB', '其前呼叫之cwd須已生效')
        assert.deepEqual(rs[4].map((v) => v.name).sort(), ['a.txt', 'n.txt'], '其前呼叫之upload須已完成, 其後之mkdir尚未執行')
        assert.deepEqual([rs[6], rs[7].size, /^257 "\/sub"/.test(rs[8].text)], [true, 3, true])
        assert.deepEqual(tree(c.fdSrv), ['a.txt', 'sub/', 'sub/a.txt', 'sub/d/', 'sub/n.txt'])
        let names = srv.cmds.slice(n0).map((v) => v.split(' ')[0].toLowerCase())
        let iStor = names.indexOf('stor')
        assert.deepEqual(names.slice(iStor - 1, iStor + 1), ['pasv', 'stor'], 'PASV之後即為其STOR')
        assert.deepEqual(names.filter((v, i) => v === 'rnto' && names[i - 1] !== 'rnfr'), [], 'RNTO之前即為其RNFR')
        assert.deepEqual(names.filter((v) => v === 'stat').length, 1)
        assert.ok(names.indexOf('stat') > names.lastIndexOf('rnto'), '列舉須於上傳改名之後')
    })

    //calls, conn與quit以外之各公開操作
    let calls = {
        ls: (ftp) => ftp.ls('.'),
        isFile: (ftp) => ftp.isFile('./a.txt'),
        isFolder: (ftp) => ftp.isFolder('./a.txt'),
        download: (ftp, c) => ftp.download('./a.txt', `${c.fdLocal}/a.txt`),
        upload: (ftp, c) => ftp.upload(`${c.fdLocal}/up.txt`, './up.txt'),
        syncToLocal: (ftp, c) => ftp.syncToLocal('.', `${c.fdLocal}/sync`),
        syncToRemote: (ftp, c) => ftp.syncToRemote(c.fdLocal, '.'),
        stat: (ftp) => ftp.stat('./a.txt'),
        mkdir: (ftp) => ftp.mkdir('./d/x'),
        cwd: (ftp) => ftp.cwd('/'),
        pwd: (ftp) => ftp.pwd(),
    }

    for (let name of Object.keys(calls)) {
        it(`${name}: 前一操作未結束時不送出任何指令, 結束後照常執行`, async function() {
            let go = gate()
            let sg = signal()
            let { c, srv, ftp } = await connected(`one-${name}`, {
                server: { hooks: { CMD: ({ cmd, arg, next }) => cmd === 'MLST' && arg === './hold' && (sg.fire(), go.wait().then(next), true) } },
            })
            put(c.fdSrv, 'a.txt', 'abc')
            put(c.fdLocal, 'up.txt', 'up')
            assert.deepEqual(Object.keys(ftp).filter((k) => !['conn', 'quit', '__doc___'].includes(k)).sort(), Object.keys(calls).sort(), '新增之公開操作須列入本表')
            let hold = resolved(ftp.stat('./hold'), 'hold')
            await sg.wait()
            let n0 = srv.cmds.length
            let settled = false
            let p = calls[name](ftp, c).finally(() => {
                settled = true
            })
            await new Promise((resolve) => setTimeout(resolve, 60)) //否定斷言之觀察窗
            assert.deepEqual([srv.cmds.slice(n0), settled, tree(c.fdSrv), tree(c.fdLocal)], [[], false, ['a.txt'], ['up.txt']])
            go.open()
            await hold
            await resolved(p, name)
            assert.ok(srv.cmds.slice(n0).filter((v) => !/^size \.\/hold/.test(v)).length > 0)
            assert.deepEqual(srv.cmds[n0], 'size ./hold', '前一操作之指令須先送完')
        })
    }

    it('一個操作失敗、逾時、連線中斷後, 排隊中之操作各自落定且結果正確', async function() {
        let st = { stall: false }
        let { c, srv, ftp } = await connected('settle', {
            client: { timeLimit: 1500 },
            server: {
                hooks: {
                    CMD: ({ cmd, arg, destroy }) => {
                        if (cmd === 'MLST' && arg === './stall') {
                            return true
                        }
                        if (cmd === 'MLST' && arg === './drop') {
                            destroy()
                            return true
                        }
                        return st.stall
                    },
                },
            },
        })
        put(c.fdSrv, 'a.txt', 'abc')
        let rs = await resolved(Promise.allSettled([
            ftp.download('./none.txt', `${c.fdLocal}/none.txt`),
            ftp.isFile('./a.txt'),
            ftp.stat('./stall'),
            ftp.isFile('./a.txt'),
            ftp.stat('./drop'),
            ftp.isFile('./a.txt'),
            ftp.download('./a.txt', `${c.fdLocal}/a.txt`),
        ]), 'all', 15000)
        assert.deepEqual(rs.map((r) => r.status === 'fulfilled' ? r.value : r.reason), [
            'ftpDownload: fpRemote is not a file',
            true,
            'ftpRaw[mlst] timeout[1500]',
            true,
            'ftpStat: the connection to the server is closed (CLOSED)',
            true,
            'ok',
        ])
        assert.deepEqual(fs.readFileSync(`${c.fdLocal}/a.txt`, 'utf8'), 'abc')
        assert.deepEqual(srv.nAccept(), 3, '逾時與斷線後各重新連線一次')
    })

    it('timeLimit自輪到該操作時起計, 不含排隊時間: 各操作之耗時合計逾timeLimit而各自未逾者皆成功', async function() {
        let { c, ftp } = await connected('limit', {
            client: { timeLimit: 2000 },
            server: { hooks: { CMD: ({ cmd, next }) => cmd === 'STAT' && (setTimeout(next, 600), true) } },
        })
        put(c.fdSrv, 'a.txt', 'abc')
        let t0 = performance.now()
        let rs = await resolved(Promise.allSettled(Array.from({ length: 5 }, () => ftp.ls('.'))), 'all', 20000)
        assert.ok(performance.now() - t0 > 2000, '前提: 合計耗時須逾timeLimit')
        assert.deepEqual(rs.map((r) => r.status), Array(5).fill('fulfilled'))
    })

    it('同步為一次操作: 不自己等自己; 同步進行中呼叫之cwd與upload於整個同步完成後才執行', async function() {
        let { c, srv, ftp } = await connected('sync')
        fs.mkdirSync(`${c.fdSrv}/sub`)
        for (let i = 0; i < 3; i++) {
            put(c.fdLocal, `src/d${i}/f.txt`, `f${i}`)
        }
        let rs = await resolved(Promise.all([
            ftp.syncToRemote(`${c.fdLocal}/src`, '.'),
            ftp.cwd('sub'),
            ftp.upload(`${c.fdLocal}/src/d0/f.txt`, './late.txt'),
            ftp.syncToLocal('/', `${c.fdLocal}/dst`),
        ]), 'all', 20000)
        assert.deepEqual([rs[0].num, rs[3].num], [3, 4])
        assert.deepEqual(tree(c.fdSrv), ['d0/', 'd0/f.txt', 'd1/', 'd1/f.txt', 'd2/', 'd2/f.txt', 'sub/', 'sub/late.txt'])
        assert.deepEqual(tree(`${c.fdLocal}/dst`), tree(c.fdSrv))
        assert.deepEqual(srv.nAccept(), 1)
    })

    it('進度回調內呼叫同一實例且等待其結果: 不互等, 該呼叫於本次操作完成後才執行', async function() {
        let { c, ftp } = await connected('nested')
        put(c.fdSrv, 'a.txt', 'abc')
        let evs = []
        let sg = signal()
        let once = false
        let cb = async () => {
            if (once) {
                return
            }
            once = true
            let b = await ftp.isFile('./a.txt')
            evs.push(`nested ${b}`)
            sg.fire()
        }
        await resolved(ftp.download('./a.txt', `${c.fdLocal}/a.txt`, cb), 'download')
        evs.push('download')
        await resolved(sg.wait(), 'nested')
        assert.deepEqual(evs, ['download', 'nested true'])
    })

    it('quit不排隊: 執行中之操作因連線中斷而reject, 排隊中者不送出任何指令而以未連線reject, 其後再conn亦不執行', async function() {
        let sg = signal()
        let { c, srv, ftp } = await connected('quit', {
            server: {
                hooks: {
                    RETR: async ({ reply, waitDs }) => {
                        reply('150 ok')
                        await waitDs()
                        sg.fire()
                    },
                },
            },
        })
        put(c.fdSrv, 'a.txt', 'abc')
        fs.writeFileSync(`${c.fdLocal}/n.txt`, 'NEW')
        fs.writeFileSync(`${c.fdLocal}/a.txt`, 'OLD')
        let ps = [
            ftp.download('./a.txt', `${c.fdLocal}/a.txt`),
            ftp.upload(`${c.fdLocal}/n.txt`, './n.txt'),
            ftp.cwd('/'),
            ftp.syncToRemote(c.fdLocal, './up'),
        ].map((p) => rejected(p, 'queued'))
        await sg.wait()
        let n0 = srv.cmds.length
        assert.deepEqual(await resolved(ftp.quit(), 'quit'), 'ok')
        let r = resolved(ftp.conn(), 'conn2')
        let [e, ...es] = await Promise.all(ps)
        assert.deepEqual([e.message, e.code], ['ftpDownload: transfer failed (CLOSED), fpLocal is not changed', 'CLOSED'])
        assert.deepEqual(es, [notInit, notInit, notInit])
        await r
        assert.deepEqual(await resolved(ftp.isFile('./a.txt'), 'after'), true)
        assert.deepEqual(srv.cmds.slice(n0).filter((v) => /^(stor|cwd|mkd|stat|pasv)/i.test(v)), [])
        assert.deepEqual(tree(c.fdSrv), ['a.txt'])
        assert.deepEqual(fs.readFileSync(`${c.fdLocal}/a.txt`, 'utf8'), 'OLD')
    })

    it('quit時執行中之操作正等伺服器回覆: 至多等timeLimit, 該操作、排隊中者與quit皆落定', async function() {
        let sg = signal()
        let { c, ftp } = await connected('quit-wait', {
            client: { timeLimit: 800 },
            server: { hooks: { CMD: ({ cmd, arg }) => cmd === 'MLST' && arg === './hold' && (sg.fire(), true) } },
        })
        put(c.fdSrv, 'a.txt', 'abc')
        let ps = [rejected(ftp.stat('./hold'), 'hold'), rejected(ftp.isFile('./a.txt'), 'queued')]
        await sg.wait()
        let q = Promise.allSettled([ftp.quit()])
        assert.deepEqual(await Promise.all(ps), ['ftpRaw[mlst] timeout[800]', notInit])
        await resolved(q, 'quit')
        assert.deepEqual(await rejected(ftp.isFile('./a.txt'), 'after'), notInit)
    })

    it('下載之最終回應晚到(數據已收完): 下載照常完成, 下一個操作待其到達才送出指令, 不把它當成自己之回應', async function() {
        let go = gate()
        let sgSent = signal()
        let { c, srv, ftp } = await connected('late-226', {
            server: {
                hooks: {
                    RETR: async ({ data, reply, waitDs, closeDsrv }) => {
                        reply('150 ok')
                        let ds = await waitDs()
                        ds.end(data)
                        sgSent.fire()
                        await go.wait()
                        reply('250 done')
                        closeDsrv()
                    },
                },
            },
        })
        put(c.fdSrv, 'a.txt', 'abc')
        assert.deepEqual(await resolved(ftp.download('./a.txt', `${c.fdLocal}/a.txt`), 'download'), 'ok')
        await sgSent.wait()
        let n0 = srv.cmds.length
        let p = ftp.pwd()
        await new Promise((resolve) => setTimeout(resolve, 100)) //否定斷言之觀察窗: 最終回應到達前不得送出下一個操作之指令
        assert.deepEqual(srv.cmds.slice(n0), [])
        go.open()
        assert.match((await resolved(p, 'pwd')).text, /^257 "\/"/)
        assert.deepEqual(srv.nAccept(), 1)
    })

    it('各操作逾時: 單次onTrace收到timeout與其階段', async function() {
        let on = ''
        let { c, ftp } = await connected('trace-timeout', {
            client: { timeLimit: 300 },
            server: { hooks: { CMD: ({ cmd }) => cmd === on } },
        })
        put(c.fdSrv, 'a.txt', 'abc')
        let ks = [
            ['ls', 'STAT', 'ls', (o) => ftp.ls('.', o)],
            ['stat', 'MLST', 'stat', (o) => ftp.stat('./a.txt', o)],
            ['isFile', 'MLST', 'stat', (o) => ftp.isFile('./a.txt', o)],
            ['isFolder', 'MLST', 'stat', (o) => ftp.isFolder('./a.txt', o)],
            ['mkdir', 'MKD', 'mkdir', (o) => ftp.mkdir('./d/x', o)],
            ['cwd', 'CWD', 'cwd', (o) => ftp.cwd('.', o)],
            ['pwd', 'PWD', 'pwd', (o) => ftp.pwd(o)],
        ]
        for (let [name, cmd, stage, fn] of ks) {
            let rec = recorder()
            on = cmd
            await rejected(fn({ onTrace: rec.onTrace }), name)
            on = ''
            assert.deepEqual(rec.evs.filter((e) => e.type === 'timeout'), [{ type: 'timeout', timeLimit: 300, stage }], name)
        }
    })

    it('下載之最終回應始終未到: 下一個操作至多等timeLimit即放棄該連線, 重新連線後照常完成', async function() {
        let { c, srv, ftp } = await connected('no-226', {
            client: { timeLimit: 600 },
            server: { hooks: { RETR: sendOnly } },
        })
        put(c.fdSrv, 'sub/a.txt', 'abc')
        await resolved(ftp.cwd('sub'), 'cwd')
        assert.deepEqual(await resolved(ftp.download('./a.txt', `${c.fdLocal}/a.txt`), 'download'), 'ok')
        let rec = recorder()
        assert.deepEqual(await resolved(ftp.isFile('./a.txt', { onTrace: rec.onTrace }), 'isFile'), true)
        assert.deepEqual(rec.evs, [{ type: 'reconnect', ok: true }])
        assert.deepEqual(srv.nAccept(), 2)
    })

    it('下載之最終回應始終未到而timeLimit較長: 下一個操作至多等10秒即放棄該連線, 重新連線後照常完成', async function() {
        let { c, srv, ftp } = await connected('no-226-long', {
            client: { timeLimit: 60000 },
            server: { hooks: { RETR: sendOnly } },
        })
        put(c.fdSrv, 'a.txt', 'abc')
        assert.deepEqual(await resolved(ftp.download('./a.txt', `${c.fdLocal}/a.txt`), 'download'), 'ok')
        //使恰為10秒之計時器立即到期, 其餘照舊: 上限非10秒者本案逾時
        let st = globalThis.setTimeout
        let ms = []
        globalThis.setTimeout = (fn, t, ...args) => {
            ms.push(t)
            return st(fn, t === 10000 ? 10 : t, ...args)
        }
        try {
            assert.deepEqual(await resolved(ftp.isFile('./a.txt'), 'isFile'), true)
        }
        finally {
            globalThis.setTimeout = st
        }
        assert.deepEqual([ms.includes(10000), srv.nAccept()], [true, 2])
    })

    it('重新連線後無法還原工作資料夾: 該操作以固定訊息reject, 排隊中之下載與上傳以未連線reject, 不懸置', async function() {
        let deny = false
        let { c, srv, ftp } = await connected('restore', {
            server: { hooks: { CMD: ({ cmd, reply }) => deny && cmd === 'CWD' && (reply('550 failed'), true) } },
        })
        put(c.fdSrv, 'w/a.txt', 'abc')
        fs.writeFileSync(`${c.fdLocal}/n.txt`, 'NEW')
        await resolved(ftp.cwd('w'), 'cwd')
        await resolved(srv.dropControls(), 'drop')
        deny = true
        let ps = [
            ftp.isFile('./a.txt'),
            ftp.download('./a.txt', `${c.fdLocal}/a.txt`),
            ftp.upload(`${c.fdLocal}/n.txt`, './n.txt'),
        ].map((p) => rejected(p, 'queued'))
        assert.deepEqual(await Promise.all(ps), [`ftpStat: can not restore the working directory after reconnecting (550), please use 'conn' to construct FTP`, notInit, notInit])
        assert.deepEqual([tree(c.fdSrv), tree(c.fdLocal)], [['w/', 'w/a.txt'], ['n.txt']])
    })

    it('等到前一操作之最終回應後不留計時器', async function() {
        let go = gate()
        let timers = () => process.getActiveResourcesInfo().filter((v) => v === 'Timeout').length
        let { c, ftp } = await connected('late-timer', {
            server: {
                hooks: {
                    RETR: async (x) => {
                        await sendOnly(x)
                        await go.wait()
                        x.reply('226 done')
                        x.closeDsrv()
                    },
                },
            },
        })
        put(c.fdSrv, 'a.txt', 'abc')
        assert.deepEqual(await resolved(ftp.download('./a.txt', `${c.fdLocal}/a.txt`), 'download'), 'ok')
        let n0 = timers()
        let p = ftp.pwd()
        await new Promise((resolve) => setImmediate(resolve))
        assert.ok(timers() > n0, '前提: 等待中有計時器')
        go.open()
        await resolved(p, 'pwd')
        assert.deepEqual(timers(), n0)
    })

    it('下載之最終回應於quit送出後才到: 不當成quit之回覆', async function() {
        let go = gate()
        let sg = signal()
        let { c, ftp } = await connected('late-226-quit', {
            server: {
                hooks: {
                    RETR: sendOnly,
                    CMD: ({ cmd, reply }) => {
                        if (cmd !== 'QUIT') {
                            return false
                        }
                        reply('226 done')
                        sg.fire()
                        go.wait().then(() => reply('221 bye'))
                        return true
                    },
                },
            },
        })
        put(c.fdSrv, 'a.txt', 'abc')
        assert.deepEqual(await resolved(ftp.download('./a.txt', `${c.fdLocal}/a.txt`), 'download'), 'ok')
        let done = false
        let p = ftp.quit().then((r) => {
            done = true
            return r
        })
        await sg.wait()
        await new Promise((resolve) => setTimeout(resolve, 100)) //否定斷言之觀察窗
        assert.deepEqual(done, false)
        go.open()
        assert.deepEqual(await resolved(p, 'quit'), 'ok')
    })

    it('排隊期間呼叫端改動opt、行程之工作目錄或本機檔: 路徑與設定以呼叫時為準, 本機檔以輪到時為準', async function() {
        let go = gate()
        let sg = signal()
        let { c, ftp } = await connected('snapshot', {
            server: { hooks: { CMD: ({ cmd, arg, next }) => cmd === 'MLST' && arg === './hold' && (sg.fire(), go.wait().then(next), true) } },
        })
        put(c.fdSrv, 'a.txt', 'abc')
        put(c.fdLocal, 'up.txt', 'OLD')
        put(c.fdLocal, 'src/s.txt', 'S')
        fs.mkdirSync(`${c.fd}/t1`)
        fs.mkdirSync(`${c.fd}/other`)
        let evs = []
        let opt = { fdDownloadTemp: `${c.fd}/t1`, onTrace: (e) => evs.push(e.type) }
        let cwd0 = process.cwd()
        let hold = ftp.stat('./hold')
        await sg.wait()
        let p1 = ftp.download('./a.txt', `${c.fdLocal}/a.txt`, null, opt)
        let p2 = ftp.upload(`${c.fdLocal}/up.txt`, './up.txt')
        let p3 = ftp.syncToLocal('.', `${c.fdLocal}/sync`)
        let p4 = ftp.syncToRemote(`${c.fdLocal}/src`, '.')
        opt.fdDownloadTemp = `${c.fd}/t2`
        opt.onTrace = null
        fs.writeFileSync(`${c.fdLocal}/up.txt`, 'NEWER')
        let fds = [c.fdLocal, c.fdSrv, `${c.fd}/t2`].map((v) => `${cwd0}/${v}`)
        try {
            process.chdir(`${c.fd}/other`)
            go.open()
            await resolved(Promise.all([hold, p1, p2, p3, p4]), 'all')
        }
        finally {
            process.chdir(cwd0)
        }
        assert.deepEqual(fs.readFileSync(`${fds[0]}/a.txt`, 'utf8'), 'abc')
        assert.deepEqual(fs.readFileSync(`${fds[1]}/up.txt`, 'utf8'), 'NEWER')
        assert.deepEqual(fs.readFileSync(`${fds[1]}/s.txt`, 'utf8'), 'S')
        assert.deepEqual(tree(`${fds[0]}/sync`), ['a.txt', 'up.txt'])
        assert.deepEqual(tree(`${c.fd}/other`), [])
        assert.ok(evs.includes('move'), '單次onTrace以呼叫時為準')
        assert.deepEqual(fs.existsSync(fds[2]), false, '單次暫存區以呼叫時為準')
    })

    it('先下載再上傳同一檔而不等候: 本機檔於輪到時才讀, 兩者皆成功', async function() {
        let { c, ftp } = await connected('chain')
        put(c.fdSrv, 'a.txt', 'abc')
        assert.deepEqual(await resolved(Promise.all([
            ftp.download('./a.txt', `${c.fdLocal}/a.txt`),
            ftp.upload(`${c.fdLocal}/a.txt`, './b.txt'),
        ]), 'all'), ['ok', 'ok'])
        assert.deepEqual(fs.readFileSync(`${c.fdSrv}/b.txt`, 'utf8'), 'abc')
    })

    it('upload之參數本身不合者於呼叫當下即拒絕; 本機檔不存在或為資料夾者於輪到時才拒絕, 不送出任何指令', async function() {
        let go = gate()
        let sg = signal()
        let { c, srv, ftp } = await connected('upload-check', {
            server: { hooks: { CMD: ({ cmd, arg, next }) => cmd === 'MLST' && arg === './hold' && (sg.fire(), go.wait().then(next), true) } },
        })
        let hold = ftp.stat('./hold')
        await sg.wait()
        assert.deepEqual(await rejected(ftp.upload(123, './x.txt'), '非字串'), 'ftpUpload: invalid fpLocal: must be a non-empty string')
        assert.deepEqual(await rejected(ftp.upload('a\0b', './x.txt'), 'NUL'), 'ftpUpload: invalid fpLocal: must not contain a NUL character')
        assert.deepEqual(await rejected(ftp.upload(c.fdLocal, './dir/'), '遠端路徑'), 'ftpUpload: fpRemote is not a file path, fpRemote is not changed')
        let nDone = 0
        let ps = [`${c.fdLocal}/none.txt`, c.fdLocal].map((v) => rejected(ftp.upload(v, './x.txt'), 'upload').finally(() => {
            nDone++
        }))
        await new Promise((resolve) => setTimeout(resolve, 60)) //否定斷言之觀察窗
        assert.deepEqual(nDone, 0)
        go.open()
        await hold
        let n0 = srv.cmds.length
        assert.deepEqual(await Promise.all(ps), Array(2).fill('ftpUpload: fpLocal is not a file'))
        assert.deepEqual(srv.cmds.slice(n0), [])
    })

    it('mkdir沒有要建立之資料夾者: 前一操作結束後才完成, 不送出任何指令; 未連線者拒絕', async function() {
        let go = gate()
        let sg = signal()
        let { c, srv, ftp } = await connected('mkdir-none', {
            server: { hooks: { CMD: ({ cmd, arg, next }) => cmd === 'MLST' && arg === './hold' && (sg.fire(), go.wait().then(next), true) } },
        })
        let hold = ftp.stat('./hold')
        await sg.wait()
        let done = false
        let p = ftp.mkdir('./x').finally(() => {
            done = true
        })
        await new Promise((resolve) => setTimeout(resolve, 60)) //否定斷言之觀察窗
        assert.deepEqual(done, false)
        go.open()
        await hold
        let n0 = srv.cmds.length
        assert.deepEqual([await resolved(p, 'mkdir'), await resolved(ftp.mkdir('x'), 'mkdir2')], ['ok', 'ok'])
        assert.deepEqual([srv.cmds.slice(n0), tree(c.fdSrv)], [[], []])
        await resolved(ftp.quit(), 'quit')
        assert.deepEqual(await rejected(ftp.mkdir('./x'), 'quit後'), notInit)
        assert.deepEqual(await rejected(h.client('FTP', srv.port, {}).mkdir('./x'), '未conn'), notInit)
    })

    it('SFTP一條連線可同時傳輸多檔, 不排隊: 前一個下載停住時後一個照常完成', async function() {
        let go = gate()
        let sg = signal()
        let { c, ftp } = await connected('sftp', {
            p: 'SFTP',
            server: { hooks: { OPEN: ({ path: p, respond }) => /hold/.test(p) ? (sg.fire(), go.wait().then(() => respond())) : respond() } },
        })
        put(c.fdSrv, 'hold.txt', 'HOLD')
        put(c.fdSrv, 'a.txt', 'abc')
        let p1 = ftp.download('./hold.txt', `${c.fdLocal}/hold.txt`)
        await sg.wait()
        assert.deepEqual(await resolved(ftp.download('./a.txt', `${c.fdLocal}/a.txt`), 'a'), 'ok')
        go.open()
        assert.deepEqual(await resolved(p1, 'hold'), 'ok')
        assert.deepEqual(fs.readFileSync(`${c.fdLocal}/hold.txt`, 'utf8'), 'HOLD')
    })

})
