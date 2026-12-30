import fs from 'fs'
import assert from 'assert/strict'
import { mock } from 'node:test'
import connKeeper from '../src/connKeeper.mjs'
import { genBytes, gate, signal, assertFile, listDir, catchUnhandled } from './lib/dlTestKit.mjs'
import { prepareDirs, harness, refusedPort, rejected, resolved } from './lib/connTestKit.mjs'
import w from 'wsemi'


//傳輸中斷線之回報(規則R-MSG-02: 下載與上傳、FTP與SFTP同形)與本機寫入較慢時之接收(規則R-DL-13); 以假伺服器重現
describe('api-transfer-loss', function() {

    let fdBase = './test/_tmp/api-transfer-loss'
    let nBody = 300000
    let h = null
    let un = null

    beforeEach(function() {
        h = harness()
        un = catchUnhandled()
    })

    afterEach(async function() {
        mock.restoreAll()
        un.stop()
        await h.cleanup()
    })

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    let connected = async (proto, name, hooks, { timeLimit = 8000, server = {} } = {}) => {
        let c = prepareDirs(fdBase, `${proto}-${name}`)
        fs.writeFileSync(`${c.fdSrv}/down.bin`, genBytes(nBody, 1))
        fs.writeFileSync(`${c.fdSrv}/up.bin`, genBytes(100, 2))
        fs.writeFileSync(`${c.fdLocal}/down.bin`, genBytes(100, 3))
        fs.writeFileSync(`${c.fdLocal}/up.bin`, genBytes(nBody, 4))
        let srv = await (proto === 'FTP' ? h.ftpServer : h.sftpServer)({ fdRoot: c.fdSrv, hooks, ...server })
        let ftp = h.client(proto, srv.port, { timeLimit, fdDownloadTemp: c.fdTemp })
        await resolved(ftp.conn(), 'conn')
        return { c, srv, ftp }
    }

    //shape, 失敗值之形狀
    let shape = (e) => [e instanceof Error, e.message, e.code, e.errOrigin instanceof Error]
    let lost = (op, side, code = 'CLOSED') => [true, `${op}: transfer failed (${code}), ${side} is not changed`, code, true]

    //once, 攔截函數只作用一次, 其後照原版(next)
    let once = (fn, next) => {
        let n = 0
        return (x) => n++ === 0 ? fn(x) : next(x)
    }

    //send, RETR照常送出全部內容
    let send = async ({ data, reply, waitDs, closeDsrv }) => {
        reply('150 ok')
        let ds = await waitDs()
        ds.once('close', () => {
            reply('226 done')
            closeDsrv()
        })
        ds.end(data)
    }

    describe('傳輸中斷線', function() {

        //half, 送出一半資料後先關閉數據連線再中斷控制連線(order為'data'), 或只中斷控制連線(數據連線隨之關閉)
        let ctlDrop = null
        let half = (order) => once(async ({ data, reply, waitDs }) => {
            let drop = ctlDrop //本案之伺服器(計時器觸發時可能已換成下一案)
            reply('150 ok')
            let ds = await waitDs()
            ds.write(data.subarray(0, 1000), () => {
                if (order === 'data') {
                    ds.end()
                    setTimeout(drop, 20)
                    return
                }
                drop()
            })
        }, send)

        let downs = {
            'FTP: 取得數據連線前': ['FTP', { retr: true }],
            'FTP: 傳到一半, 控制連線先斷': ['FTP', { RETR: half('ctl') }],
            'FTP: 傳到一半, 數據連線先斷': ['FTP', { RETR: half('data') }],
            'FTP: 傳到一半, 伺服器告知將關閉(421)而尚未關閉': ['FTP', {
                RETR: once(async ({ data, reply, waitDs }) => {
                    reply('150 ok')
                    let ds = await waitDs()
                    ds.write(data.subarray(0, 1000), () => {
                        reply('421 closing control connection')
                        ds.end()
                    })
                }, send),
            }],
            'SFTP: 開檔時': ['SFTP', { OPEN: once((x) => x.client.end(), (x) => x.respond()) }],
            'SFTP: 傳到一半': ['SFTP', { READ: once((x) => x.client.end(), (x) => x.respond()) }],
        }

        for (let k of Object.keys(downs)) {
            it(`下載, ${k}: 固定訊息之Error, 舊檔不動, 其後可再下載`, async function() {
                let [proto, hooks] = downs[k]
                if (hooks.retr) {
                    let n = 0
                    hooks = { CMD: (x) => x.cmd === 'RETR' && n++ === 0 && (x.destroy(), true) }
                }
                let { c, srv, ftp } = await connected(proto, `down-${Object.keys(downs).indexOf(k)}`, hooks)
                ctlDrop = () => srv.dropControls()
                assert.deepEqual(shape(await rejected(ftp.download('./down.bin', `${c.fdLocal}/down.bin`), 'download')), lost('ftpDownload', 'fpLocal'))
                assertFile(`${c.fdLocal}/down.bin`, genBytes(100, 3), '舊檔不動')
                assert.deepEqual(listDir(c.fdTemp), [])
                assert.deepEqual(await resolved(ftp.download('./down.bin', `${c.fdLocal}/down.bin`), '再下載'), 'ok')
                assertFile(`${c.fdLocal}/down.bin`, genBytes(nBody, 1), '再下載之內容')
                assert.deepEqual(un.list, [])
            })
        }

        let ups = {
            'FTP: STOR送出後': ['FTP', { STOR: once((x) => x.destroy(), (x) => x.store()) }],
            'SFTP: 寫入時': ['SFTP', { WRITE: once((x) => x.client.end(), (x) => x.respond()) }],
        }

        for (let k of Object.keys(ups)) {
            it(`上傳, ${k}: 與下載同形, 舊檔不動`, async function() {
                let [proto, hooks] = ups[k]
                let { c, ftp } = await connected(proto, `up-${Object.keys(ups).indexOf(k)}`, hooks)
                let e = await rejected(ftp.upload(`${c.fdLocal}/up.bin`, './up.bin'), 'upload')
                assert.deepEqual(shape(e), lost('ftpUpload', 'fpRemote'))
                assertFile(`${c.fdSrv}/up.bin`, genBytes(100, 2), '舊檔不動')
                assert.deepEqual(await resolved(ftp.upload(`${c.fdLocal}/up.bin`, './up.bin'), '再上傳'), 'ok')
                assert.deepEqual(un.list, [])
            })
        }

        it('FTP下載未收完整而控制連線仍在: 照舊以大小不符拒絕(不當成斷線)', async function() {
            let { c, srv, ftp } = await connected('FTP', 'short', {
                RETR: (x) => send({ ...x, data: x.data.subarray(0, 1000) }),
            })
            let e = await rejected(ftp.download('./down.bin', `${c.fdLocal}/down.bin`), 'download')
            assert.deepEqual(e, `ftpDownload: downloaded size[1000] does not match remote size[${nBody}], fpLocal is not changed`)
            assert.deepEqual([await resolved(ftp.isFile('./down.bin'), 'isFile'), srv.nAccept()], [true, 1])
        })

        it('FTP下載已收完整而控制連線隨即中斷: 照常完成', async function() {
            let { c, srv, ftp } = await connected('FTP', 'full-drop', {
                RETR: async ({ data, reply, waitDs }) => {
                    reply('150 ok')
                    let ds = await waitDs()
                    ds.once('close', () => srv.dropControls({ how: 'end' })) //傳輸之最終回應始終不到
                    ds.end(data)
                },
            })
            assert.deepEqual(await resolved(ftp.download('./down.bin', `${c.fdLocal}/down.bin`), 'download'), 'ok')
            assertFile(`${c.fdLocal}/down.bin`, genBytes(nBody, 1), '內容')
        })

        it('FTP下載之數據連線連不上而控制連線仍在: 帶該錯誤之代碼, 不當成斷線', async function() {
            let port = await refusedPort()
            let { c, ftp } = await connected('FTP', 'refused', {
                CMD: (x) => x.cmd === 'PASV' && (x.reply(`227 Entering Passive Mode (127,0,0,1,${Math.floor(port / 256)},${port % 256})`), true),
            })
            let e = await rejected(ftp.download('./down.bin', `${c.fdLocal}/down.bin`), 'download')
            assert.deepEqual(shape(e), lost('ftpDownload', 'fpLocal', 'ECONNREFUSED'))
        })

        it('失敗值為null或undefined者亦判為失敗, 不當成成功而繼續(SFTP下載之查詢階段)', async function() {
            for (let v of [null, undefined]) {
                let { c, ftp } = await connected('SFTP', `none-${v}`, {})
                let real = connKeeper.reqLink
                mock.method(connKeeper, 'reqLink', (link, run, o) => o.stage === 'stat' ? Promise.reject(v) : real(link, run, o))
                let r = await Promise.allSettled([ftp.download('./down.bin', `${c.fdLocal}/down.bin`)])
                mock.restoreAll()
                assert.deepEqual([r[0].status, typeof r[0].reason === 'string' && r[0].reason.includes('is not a file')], ['rejected', false])
                assertFile(`${c.fdLocal}/down.bin`, genBytes(100, 3), '舊檔不動')
            }
        })

    })

    describe('本機寫入較慢(FTP下載)', function() {

        //slow, 暫存檔之每次寫入經fn(寫入函數)才完成, 回傳紀錄之最大積存位元組數
        let slow = (fn) => {
            let st = { max: 0, n: 0 }
            let real = fs.createWriteStream
            mock.method(fs, 'createWriteStream', (...args) => {
                let wt = real(...args)
                let write = wt._write
                wt._writev = null
                wt._write = function(...a) {
                    st.max = Math.max(st.max, wt.writableLength)
                    st.n++
                    fn(() => write.apply(this, a), st.n)
                }
                return wt
            })
            return st
        }

        it('接收隨寫入暫停與恢復: 積存於記憶體者不隨檔案大小增加, 內容正確', async function() {
            let { c, ftp } = await connected('FTP', 'slow', {}, { timeLimit: 30000 })
            let body = genBytes(6 * 1024 * 1024, 5)
            fs.writeFileSync(`${c.fdSrv}/big.bin`, body)
            let st = slow((write) => setTimeout(write, 1))
            assert.deepEqual(await resolved(ftp.download('./big.bin', `${c.fdLocal}/big.bin`), 'download', 30000), 'ok')
            assertFile(`${c.fdLocal}/big.bin`, body, '內容')
            assert.ok(st.max < 1024 * 1024, `最大積存${st.max}`)
        })

        it('暫停期間伺服器中斷兩連線: 寫入恢復後以傳輸中斷線結束, 不懸置', async function() {
            let go = gate()
            let sg = signal()
            let conns = null
            let { c, srv, ftp } = await connected('FTP', 'paused-drop', {
                RETR: async ({ data, reply, waitDs }) => {
                    reply('150 ok')
                    conns = await waitDs()
                    conns.write(data.subarray(0, 200000))
                },
            })
            slow((write, n) => {
                if (n > 1) {
                    write()
                    return
                }
                sg.fire()
                go.wait().then(write)
            })
            let p = rejected(ftp.download('./down.bin', `${c.fdLocal}/down.bin`), 'download')
            await sg.wait()
            conns.destroy()
            await resolved(srv.dropControls(), 'drop')
            go.open()
            assert.deepEqual(shape(await p), lost('ftpDownload', 'fpLocal'))
            assertFile(`${c.fdLocal}/down.bin`, genBytes(100, 3), '舊檔不動')
            assert.deepEqual(un.list, [])
        })

        it('暫停期間逾時: 依timeLimit拒絕, 其後同一實例可再下載', async function() {
            let go = gate()
            let { c, ftp } = await connected('FTP', 'paused-timeout', {}, { timeLimit: 700 })
            slow((write) => go.wait().then(write))
            let p = rejected(ftp.download('./down.bin', `${c.fdLocal}/down.bin`), 'download')
            assert.deepEqual(await p, 'ftpDownload timeout[700]')
            go.open()
            mock.restoreAll()
            assert.deepEqual(await resolved(ftp.download('./down.bin', `${c.fdLocal}/down.bin`), '再下載'), 'ok')
            assertFile(`${c.fdLocal}/down.bin`, genBytes(nBody, 1), '再下載之內容')
            assert.deepEqual(un.list, [])
        })

    })

})
