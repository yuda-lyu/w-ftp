import fs from 'fs'
import path from 'path'
import assert from 'assert'
import { Readable, Writable } from 'stream'
import { mock } from 'node:test'
import w from 'wsemi'
import net from 'net'
import genOpErr from '../src/genOpErr.mjs'
import connKeeper from '../src/connKeeper.mjs'
import { prepareDirs, put, harness, rejected, resolved } from './lib/connTestKit.mjs'
import { settleWithin } from './lib/dlTestKit.mjs'


//伺服器回應與傳輸錯誤: 以固定訊息`<op>: <固定詞彙> (<code>)`之Error拒絕(不帶路徑與伺服器原文), code沿用原錯誤(FTP回應碼與SFTP狀態碼為數字, 其餘為代碼字串),
//  原錯誤(憑證經遮罩)置於errOrigin(輸入參數之檢測機制規格V20⑥、診斷輸出與遮罩D3; 規則R-MSG-02); stat之{ err }結果照舊(僅遮憑證); cwd之目標非既有資料夾依V19
describe('api-error-code', function() {

    let fdBase = './test/_tmp/api-error-code'
    let SECRET = 'S3cretPath'
    let PW = 'Sup3rPw0rd'
    let TL = 5000

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    //chkErr, 斷言e為固定訊息之Error: 訊息恰為`<head> (<code>)<tail>`且不帶標記值; 回傳e
    let chkErr = (e, head, code, tail = '') => {
        assert.ok(e instanceof Error, `須為Error(${typeof e}: ${String(e)})`)
        assert.strict.deepEqual([e.message, e.code], [`${head} (${code})${tail}`, code])
        assert.ok(!e.message.includes(SECRET), e.message)
        return e
    }

    for (let proto of ['FTP', 'SFTP']) {

        describe(`${proto}`, function() {

            let h = null
            beforeEach(function() {
                h = harness()
            })
            afterEach(async function() {
                mock.restoreAll()
                await h.cleanup()
            })

            let setup = async (name, opt = {}) => {
                let c = prepareDirs(fdBase, `${proto}-${name}`)
                put(c.fdSrv, `${SECRET}.bin`, 'payload')
                put(c.fdSrv, `${SECRET}-file`, 'x')
                put(c.fdLocal, `${SECRET}-up.bin`, 'upload body')
                let srv = proto === 'FTP' ? await h.ftpServer({ fdRoot: c.fdSrv, password: PW, ...opt }) : await h.sftpServer({ fdRoot: c.fdSrv, password: PW, ...opt })
                let ftp = h.client(proto, srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp, password: PW })
                await resolved(ftp.conn(), 'conn')
                return { c, srv, ftp }
            }

            it('download傳輸失敗: 固定訊息與code, 舊檔不動, 暫存區無殘檔', async function() {
                let opt = proto === 'FTP'
                    ? {
                        hooks: {
                            RETR: async (ctx) => {
                                ctx.reply(`425 can not open data connection ${SECRET}`)
                                ctx.closeDsrv()
                            },
                        },
                    }
                    : { hooks: { OPEN: ({ fail }) => fail() } }
                let { c, ftp } = await setup('dl', opt)
                let fp = `${c.fdLocal}/${SECRET}.out`
                put(c.fdLocal, `${SECRET}.out`, 'OLD')
                let e = await rejected(ftp.download(`${SECRET}.bin`, fp), 'download')
                //FTP為回應碼, SFTP為狀態碼(4即SSH_FX_FAILURE), 皆為數字
                chkErr(e, 'ftpDownload: transfer failed', proto === 'FTP' ? 425 : 4, ', fpLocal is not changed')
                assert.ok(e.errOrigin instanceof Error, '原錯誤須置於errOrigin')
                if (proto === 'FTP') {
                    assert.ok(e.errOrigin.message.includes('can not open data connection'), e.errOrigin.message)
                }
                assert.strict.deepEqual(fs.readFileSync(fp, 'utf8'), 'OLD')
                assert.strict.deepEqual(fs.existsSync(c.fdTemp) ? fs.readdirSync(c.fdTemp) : [], [])
            })

            it('upload之本機讀取失敗: 固定訊息與code, 不帶本機路徑, 遠端無殘檔', async function() {
                let { c, ftp } = await setup('up-read')
                let real = fs.createReadStream
                mock.method(fs, 'createReadStream', (fp, ...args) => {
                    if (!String(fp).includes(`${SECRET}-up`)) {
                        return real(fp, ...args)
                    }
                    return new Readable({
                        read() {
                            let err = new Error(`EACCES: permission denied, open '${fp}'`)
                            err.code = 'EACCES'
                            this.destroy(err)
                        },
                    })
                })
                let e = await rejected(ftp.upload(`${c.fdLocal}/${SECRET}-up.bin`, 't.bin'), 'upload')
                chkErr(e, 'ftpUpload: transfer failed', 'EACCES', ', fpRemote is not changed')
                assert.ok(e.errOrigin.message.includes(SECRET), 'errOrigin保留原錯誤')
                assert.strict.deepEqual(fs.readdirSync(c.fdSrv).filter((v) => v.startsWith('t.bin')), [])
            })

            it('upload之來源於種類檢查後消失: 固定訊息與code, 不帶本機路徑, 遠端無殘檔', async function() {
                let { c, ftp } = await setup('up-gone')
                let fp = `${c.fdLocal}/${SECRET}-up.bin`
                let fpAbs = path.resolve(fp) //本機路徑於呼叫時定案為絕對路徑(規則R-FS-03)
                let real = fs.statSync
                let n = 0
                mock.method(fs, 'statSync', (p, ...args) => {
                    if (String(p) === fpAbs && ++n > 1) { //第1次為檔案種類檢查, 其後視為來源已消失
                        let err = new Error(`ENOENT: no such file or directory, stat '${p}'`)
                        err.code = 'ENOENT'
                        throw err
                    }
                    return real(p, ...args)
                })
                let e = await rejected(ftp.upload(fp, 't.bin'), 'upload')
                chkErr(e, 'ftpUpload: can not read fpLocal', 'ENOENT', ', fpRemote is not changed')
                assert.ok(e.errOrigin.message.includes(SECRET), 'errOrigin保留原錯誤')
                assert.strict.deepEqual(fs.readdirSync(c.fdSrv).filter((v) => v.startsWith('t.bin')), [])
            })

            it('upload之來源取不到有效大小: 固定訊息, 遠端無殘檔', async function() {
                let { c, ftp } = await setup('up-size')
                let fp = `${c.fdLocal}/${SECRET}-up.bin`
                let fpAbs = path.resolve(fp)
                let real = fs.statSync
                let size = 0
                let n = 0
                mock.method(fs, 'statSync', (p, ...args) => String(p) === fpAbs && ++n > 1 ? { size } : real(p, ...args)) //第1次為檔案種類檢查
                for (size of [-1, NaN, 1.5]) {
                    n = 0
                    assert.strict.deepEqual(await rejected(ftp.upload(fp, 't.bin'), 'upload'), 'ftpUpload: can not get the size of file fpLocal', String(size))
                }
                assert.strict.deepEqual(fs.readdirSync(c.fdSrv).filter((v) => v.startsWith('t.bin')), [])
            })

            it('upload之遠端資料夾建不出(既為檔案): 固定訊息與code, 不帶路徑', async function() {
                let opt = proto === 'FTP' ? { hooks: { CMD: ({ cmd, reply }) => cmd === 'MKD' && (reply(`550 ${SECRET} denied`), true) } } : {}
                let { c, ftp } = await setup('up-mkdir', opt)
                let e = await rejected(ftp.upload(`${c.fdLocal}/${SECRET}-up.bin`, `${SECRET}-file/sub/t.bin`), 'upload')
                assert.ok(e instanceof Error, `須為Error(${String(e)})`)
                //預期碼依來源寫定, 不取自實際值: FTP為伺服器回應550; SFTP為ssh2-sftp-client對上層為檔案者之ERR_BAD_PATH
                chkErr(e, 'ftpUpload: can not create the folder of fpRemote', proto === 'FTP' ? 550 : 'ERR_BAD_PATH', ', fpRemote is not changed')
                assert.ok(e.errOrigin instanceof Error)
            })

            it('mkdir失敗: 固定訊息與code, 不帶路徑', async function() {
                let opt = proto === 'FTP' ? { hooks: { CMD: ({ cmd, reply }) => cmd === 'MKD' && (reply(`550 ${SECRET} denied`), true) } } : {}
                let { ftp } = await setup('mkdir', opt)
                let e = await rejected(ftp.mkdir(`${SECRET}-file/sub/t.bin`), 'mkdir')
                assert.ok(e instanceof Error, `須為Error(${String(e)})`)
                chkErr(e, 'ftpMkdir: the server request failed', proto === 'FTP' ? 550 : 'ERR_BAD_PATH')
                assert.ok(e.errOrigin instanceof Error)
            })

            it('stat之{ err }結果照舊(伺服器原文, 非reject)', async function() {
                let { ftp } = await setup('stat')
                let r = await resolved(ftp.stat(`${SECRET}.none`), 'stat')
                let s = proto === 'FTP' ? r.rmlst.err : r.err
                assert.ok(typeof s === 'string' && s.startsWith('Error: '), String(s))
            })

        })

    }

    describe('FTP伺服器回應', function() {

        let h = null
        beforeEach(function() {
            h = harness()
        })
        afterEach(async function() {
            mock.restoreAll()
            await h.cleanup()
        })

        let setup = async (name, cmdHook) => {
            let c = prepareDirs(fdBase, `ftp-reply-${name}`)
            put(c.fdSrv, `${SECRET}.bin`, 'payload')
            put(c.fdLocal, 'up.bin', 'upload body')
            let srv = await h.ftpServer({ fdRoot: c.fdSrv, password: PW, hooks: { CMD: cmdHook } })
            let ftp = h.client('FTP', srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp, password: PW })
            await resolved(ftp.conn(), 'conn')
            return { c, srv, ftp }
        }

        it('ls、cwd、pwd、quit被拒: 固定訊息與回應碼, 伺服器原文只在errOrigin', async function() {
            let { ftp } = await setup('ops', ({ cmd, reply }) => {
                let rs = { STAT: '550', CWD: '550', PWD: '502', QUIT: '500' }
                return rs[cmd] !== undefined && (reply(`${rs[cmd]} refused ${SECRET}`), true)
            })
            for (let [op, fn, code] of [
                ['ftpLs', () => ftp.ls(SECRET), 550],
                ['ftpCwd', () => ftp.cwd(SECRET), 550],
                ['ftpPwd', () => ftp.pwd(), 502],
                ['ftpQuit', () => ftp.quit(), 500],
            ]) {
                let e = await rejected(fn(), op)
                chkErr(e, `${op}: the server request failed`, code)
                assert.ok(e.errOrigin.message.includes(`refused ${SECRET}`), e.errOrigin.message)
            }
        })

        it('帳號:密碼並列形式之短密碼亦於errOrigin遮罩(FTP回應與SFTP訊息)', async function() {
            //少於4字元之密碼只於「帳號:密碼」並列形式遮罩, 須帳號與密碼兩者皆交給遮罩函數(帳號u1、密碼p1)
            let srvShort = await h.ftpServer({ fdRoot: prepareDirs(fdBase, 'ftp-mask-pair').fdSrv, hooks: { CMD: ({ cmd, reply }) => cmd === 'CWD' && (reply('550 denied u1:p1 here'), true) } })
            let ftpShort = h.client('FTP', srvShort.port, { timeLimit: TL })
            await resolved(ftpShort.conn(), 'conn')
            let e = await rejected(ftpShort.cwd('x'), 'cwd')
            chkErr(e, 'ftpCwd: the server request failed', 550)
            assert.ok(!e.errOrigin.message.includes('u1:p1') && e.errOrigin.message.includes('***'), e.errOrigin.message)

            let c = prepareDirs(fdBase, 'sftp-mask-pair')
            let srvS = await h.sftpServer({ fdRoot: c.fdSrv })
            let sftp = h.client('SFTP', srvS.port, { timeLimit: TL })
            await resolved(sftp.conn(), 'conn')
            let eS = await rejected(sftp.ls('nodir-u1:p1'), 'ls')
            assert.ok(eS.errOrigin instanceof Error)
            assert.ok(!eS.errOrigin.message.includes('u1:p1') && eS.errOrigin.message.includes('***'), eS.errOrigin.message)
        })

        it('伺服器回應含帳密者: errOrigin與stat之err遮罩後交出, 訊息不帶', async function() {
            let { ftp } = await setup('mask', ({ cmd, reply }) => (cmd === 'CWD' || cmd === 'MLST') && (reply(`550 denied u1:${PW} here`), true))
            let e = await rejected(ftp.cwd(SECRET), 'cwd')
            chkErr(e, 'ftpCwd: the server request failed', 550)
            assert.ok(!e.errOrigin.message.includes(PW) && e.errOrigin.message.includes('***'), e.errOrigin.message)
            assert.ok(!String(e.errOrigin.stack).includes(PW), 'stack亦遮')
            let r = await resolved(ftp.stat('x.bin'), 'stat')
            assert.ok(!r.rmlst.err.includes(PW) && r.rmlst.err.includes('***'), r.rmlst.err)
        })

        //上傳中控制連線被伺服器關閉(未回覆該指令): 固定訊息與代碼CLOSED, 暫存經重新連線清除, 舊目標不變(規則R-MSG-02、R-CN-02)
        it('upload之傳輸中控制連線關閉: 固定訊息與code為CLOSED, errOrigin為原錯誤, 暫存清除而舊目標不變', async function() {
            let c = prepareDirs(fdBase, 'ftp-reply-stor-closed')
            put(c.fdSrv, 't.bin', 'OLD')
            put(c.fdLocal, 'up.bin', 'upload body')
            let srv = await h.ftpServer({
                fdRoot: c.fdSrv,
                password: PW,
                hooks: {
                    STOR: async ({ fp, reply, waitDs, destroy }) => {
                        fs.writeFileSync(fp, '')
                        reply('150 ok')
                        await waitDs()
                        destroy()
                    },
                },
            })
            let ftp = h.client('FTP', srv.port, { timeLimit: TL, password: PW })
            await resolved(ftp.conn(), 'conn')
            let e = await rejected(ftp.upload(`${c.fdLocal}/up.bin`, 't.bin'), 'upload')
            chkErr(e, 'ftpUpload: transfer failed', 'CLOSED', ', fpRemote is not changed')
            assert.strict.deepEqual(e.errOrigin.message, 'connection closed during transfer')
            assert.strict.deepEqual(fs.readdirSync(c.fdSrv), ['t.bin'])
            assert.strict.deepEqual(fs.readFileSync(`${c.fdSrv}/t.bin`, 'utf8'), 'OLD')
        })

        it('upload建資料夾時控制連線關閉: 固定訊息與code為CLOSED', async function() {
            let { c, ftp } = await setup('mkd-closed', ({ cmd, destroy }) => cmd === 'MKD' && (destroy(), true))
            let e = await rejected(ftp.upload(`${c.fdLocal}/up.bin`, 'sub/t.bin'), 'upload')
            chkErr(e, 'ftpUpload: can not create the folder of fpRemote', 'CLOSED', ', fpRemote is not changed')
            assert.strict.deepEqual(e.errOrigin.message, 'connection closed')
        })

        //quit時控制連線被重置(非伺服器回應): 固定訊息帶連線死因代碼(規則R-CN-03)
        it('quit時控制連線被重置: 固定訊息帶連線死因代碼', async function() {
            let { ftp } = await setup('quit-reset', ({ cmd, reset }) => cmd === 'QUIT' && (reset(), true))
            let e = await rejected(ftp.quit(), 'quit')
            assert.strict.deepEqual(e, 'ftpQuit: the connection to the server is closed (ECONNRESET)')
        })

        //jsftp之quit回呼以非回應之錯誤先於斷線通知被呼叫之次序(以替換raw模擬): 代碼仍取連線死因
        it('quit之回呼先於斷線通知: 固定訊息帶連線死因代碼', async function() {
            let real = connKeeper.reqLink
            let link = null
            mock.method(connKeeper, 'reqLink', (l, run, o) => {
                link = l
                return real(l, run, o)
            })
            let { ftp } = await setup('quit-cb-first')
            await resolved(ftp.pwd(), 'pwd')
            link.client.raw = (cmd, cb) => {
                link.markDead('ECONNRESET')
                cb(Object.assign(new Error('x'), { code: 'ECONNRESET' }))
            }
            assert.strict.deepEqual(await rejected(ftp.quit(), 'quit'), 'ftpQuit: the connection to the server is closed (ECONNRESET)')
        })

        it('ls改走LIST而數據連線被拒: 固定訊息帶連線錯誤代碼', async function() {
            let port = await new Promise((resolve) => {
                let s = net.createServer()
                s.listen(0, '127.0.0.1', () => {
                    let p = s.address().port
                    s.close(() => resolve(p))
                })
            })
            let { ftp } = await setup('list-refused', ({ cmd, reply }) => {
                if (cmd === 'STAT') {
                    reply('502 not implemented')
                    return true
                }
                if (cmd === 'PASV') {
                    reply(`227 Entering Passive Mode (127,0,0,1,${Math.floor(port / 256)},${port % 256})`)
                    return true
                }
            })
            let e = await rejected(ftp.ls('x'), 'ls')
            assert.strict.deepEqual(e, 'ftpLs: the connection to the server failed (ECONNREFUSED)')
        })

        //指令錯誤之對應(規則R-CN-03、R-MSG-02): 連線已中斷之分支於實際連線僅在競態時經過, 以捕捉之對應函數直接驗證
        it('指令錯誤之對應: 連線已中斷時非伺服器回應以連線訊息與死因代碼; 伺服器回應仍以回應碼', async function() {
            let real = connKeeper.reqLink
            let mapErr = null
            mock.method(connKeeper, 'reqLink', (link, run, o) => {
                mapErr = o.mapErr
                return real(link, run, o)
            })
            let { ftp } = await setup('map-err')
            await resolved(ftp.pwd(), 'pwd')
            assert.ok(typeof mapErr === 'function')
            let dead = { dead: true, code: 'TIMEOUT' }
            assert.strict.deepEqual(mapErr(Object.assign(new Error('x'), { code: 'ECONNRESET' }), dead, 'ftpLs'), 'ftpLs: the connection to the server is closed (TIMEOUT)')
            chkErr(mapErr(Object.assign(new Error('550 refused'), { code: 550 }), dead, 'ftpLs'), 'ftpLs: the server request failed', 550)
            assert.strict.deepEqual(mapErr(Object.assign(new Error('x'), { code: 'EPIPE' }), { dead: false, code: '' }, 'ftpLs'), 'ftpLs: the connection to the server failed (EPIPE)')
        })

        //jsftp之隱式重連停用(規則R-CN-04): 控制連線已死時指令以錯誤回呼結束, 不送出
        it('守門: 連線已死時指令以CLOSED錯誤回呼且不送出', async function() {
            let real = connKeeper.reqLink
            let link = null
            mock.method(connKeeper, 'reqLink', (l, run, o) => {
                link = l
                return real(l, run, o)
            })
            let { srv, ftp } = await setup('guard-dead')
            await resolved(ftp.pwd(), 'pwd')
            link.markDead('TIMEOUT')
            let r = await settleWithin(new Promise((resolve) => link.client.execute('NOOP', resolve)), 3000)
            assert.ok(r.settled && r.ok, '須回呼')
            assert.ok(r.value instanceof Error)
            assert.strict.deepEqual(r.value.code, 'CLOSED')
            assert.ok(!srv.cmds.includes('NOOP'))
        })

        it('下載寫入暫存檔失敗: 固定訊息與code, 不帶暫存路徑', async function() {
            let { c, ftp } = await setup('write')
            let real = fs.createWriteStream
            mock.method(fs, 'createWriteStream', (fp, ...args) => {
                if (!String(fp).includes('dltemp')) {
                    return real(fp, ...args)
                }
                return new Writable({
                    write: (chunk, enc, cb) => {
                        let err = new Error(`ENOSPC: no space left on device, write '${fp}'`)
                        err.code = 'ENOSPC'
                        cb(err)
                    },
                })
            })
            let e = await rejected(ftp.download(`${SECRET}.bin`, `${c.fdLocal}/o.bin`), 'download')
            chkErr(e, 'ftpDownload: transfer failed', 'ENOSPC', ', fpLocal is not changed')
            assert.ok(e.errOrigin.message.includes('dltemp'), e.errOrigin.message)
        })

    })

    //轉換函數本身之代碼判定(規則R-MSG-02: code保留原值, 回應碼與狀態碼為數字, 其餘為固定詞彙代碼字串, 取不到為UNKNOWN)
    describe('轉換函數之代碼', function() {
        let toOpErr = genOpErr({ username: 'u1', password: 'p1-secret' })

        it('代碼非固定詞彙或缺代碼者為UNKNOWN(可由呼叫端指定), 不帶外來字串', function() {
            for (let err of [new Error('x'), Object.assign(new Error('x'), { code: '/home/u1/a' }), Object.assign(new Error('x'), { code: 'no such file' }), {}]) {
                let e = toOpErr(err, 'ftpLs: the server request failed')
                assert.strict.deepEqual([e.message, e.code], ['ftpLs: the server request failed (UNKNOWN)', 'UNKNOWN'])
                let e2 = toOpErr(err, 'ftpLs: the server request failed', '', 'CLOSED')
                assert.strict.deepEqual([e2.message, e2.code], ['ftpLs: the server request failed (CLOSED)', 'CLOSED'])
            }
        })

        it('固定詞彙代碼與數字代碼原樣; 本套件之固定訊息字串原樣回傳', function() {
            let e = toOpErr(Object.assign(new Error('x'), { code: 'ENOSPC' }), 'ftpDownload: transfer failed', ', fpLocal is not changed')
            assert.strict.deepEqual([e.message, e.code], ['ftpDownload: transfer failed (ENOSPC), fpLocal is not changed', 'ENOSPC'])
            assert.strict.deepEqual(toOpErr({ code: 550 }, 'x').code, 550)
            assert.strict.deepEqual(toOpErr('ftpConn timeout[1000]', 'x'), 'ftpConn timeout[1000]')
        })
    })

    describe('SFTP', function() {

        let h = null
        beforeEach(function() {
            h = harness()
        })
        afterEach(async function() {
            mock.restoreAll()
            await h.cleanup()
        })

        let setup = async (name) => {
            let c = prepareDirs(fdBase, `sftp-only-${name}`)
            put(c.fdSrv, `${SECRET}-file`, 'x')
            put(c.fdSrv, `dir/in.txt`, 'in')
            let srv = await h.sftpServer({ fdRoot: c.fdSrv })
            let ftp = h.client('SFTP', srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp })
            await resolved(ftp.conn(), 'conn')
            return { c, srv, ftp }
        }

        it('ls不存在之資料夾: 固定訊息與code, 不帶路徑', async function() {
            let { ftp } = await setup('ls')
            let e = await rejected(ftp.ls(`${SECRET}.none`), 'ls')
            chkErr(e, 'ftpLs: the server request failed', 2)
            assert.ok(e.errOrigin.message.includes(SECRET), e.errOrigin.message)
        })

        it('cwd之目標不存在或非資料夾: V19固定訊息, 工作資料夾不變', async function() {
            let { ftp } = await setup('cwd')
            let p0 = await resolved(ftp.cwd('dir'), 'cwd dir')
            for (let v of [`/${SECRET}.none`, `/${SECRET}-file`]) {
                assert.strict.deepEqual(await rejected(ftp.cwd(v), v), 'ftpCwd: invalid fpRemote: must be an existing folder')
            }
            assert.strict.deepEqual(await resolved(ftp.pwd(), 'pwd'), p0)
        })

        it('upload時連不上伺服器: 固定訊息帶連線錯誤代碼, 不帶路徑', async function() {
            let { c, srv, ftp } = await setup('up-refused')
            put(c.fdLocal, 'up.bin', 'upload body')
            await resolved(srv.dropClients(), 'drop')
            await srv.close()
            assert.strict.deepEqual(await rejected(ftp.upload(`${c.fdLocal}/up.bin`, 't.bin'), 'upload', 15000), 'ftpUpload: can not reconnect to the server (ECONNREFUSED)')
        })

        //取得連線後、寫入前SFTP通道已不在(關閉事件尚未到達)之競態, 以移除通道模擬: 固定訊息與code為CLOSED, 不得懸置
        it('upload之SFTP通道於寫入前消失: 固定訊息與code為CLOSED, 不懸置', async function() {
            let real = connKeeper.genLink
            let links = []
            mock.method(connKeeper, 'genLink', (...args) => {
                let l = real(...args)
                links.push(l)
                return l
            })
            let { c, ftp } = await setup('no-channel')
            put(c.fdLocal, 'up.bin', 'upload body')
            let fp = `${c.fdLocal}/up.bin`
            let fpAbs = path.resolve(fp)
            let realStat = fs.statSync
            let n = 0
            mock.method(fs, 'statSync', (p, ...args) => {
                if (String(p) === fpAbs && ++n === 2) { //第2次為上傳前之大小讀取, 其後取得連線並寫入
                    links[0].client.sftp = undefined
                }
                return realStat(p, ...args)
            })
            let e = await rejected(ftp.upload(fp, 't.bin'), 'upload', 15000)
            assert.ok(e.message.startsWith('ftpUpload: transfer failed (CLOSED), fpRemote is not changed'), String(e.message || e))
            assert.strict.deepEqual(e.code, 'CLOSED')
        })

        //連線關閉事件先於待回應寫入之結果者, 以本套件之CLOSED錯誤結束(原錯誤帶code); 以首次進度回報時送出關閉事件模擬
        it('upload之傳輸中連線關閉: 固定訊息與code為CLOSED, errOrigin帶code', async function() {
            let real = connKeeper.genLink
            let links = []
            mock.method(connKeeper, 'genLink', (...args) => {
                let l = real(...args)
                links.push(l)
                return l
            })
            let { c, ftp } = await setup('close-mid')
            put(c.fdLocal, 'big.bin', Buffer.alloc(4 * 1024 * 1024, 7))
            let fired = false
            let e = await rejected(ftp.upload(`${c.fdLocal}/big.bin`, 't.bin', () => {
                if (!fired) {
                    fired = true
                    links[0].client.client.emit('close')
                }
            }), 'upload', 15000)
            chkErr(e, 'ftpUpload: transfer failed', 'CLOSED', ', fpRemote is not changed')
            assert.strict.deepEqual([e.errOrigin.message, e.errOrigin.code], ['connection closed during transfer', 'CLOSED'])
            assert.strict.deepEqual(fs.readdirSync(c.fdSrv).filter((v) => v.startsWith('t.bin')), [])
        })

    })

})
