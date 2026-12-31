import fs from 'fs'
import assert from 'assert/strict'
import { recorder } from './lib/dlTestKit.mjs'
import { prepareDirs, put, tree, harness, rejected, resolved } from './lib/connTestKit.mjs'
import w from 'wsemi'


//syncToRemote之遠端資料夾列舉失敗時(規則R-LS-04): 確認該路徑確實不存在才當成空資料夾而由上傳逐層建立; 查不出、無權限、路徑為檔案、連線中斷者以原列舉之錯誤拒絕, 不傳輸也不刪除任何檔
//  表為[列舉之回覆] x [實際情形], 每格一案; 以假伺服器重現
describe('api-sync-remote-missing', function() {

    let fdBase = './test/_tmp/api-sync-remote-missing'
    let fd = './d1/d2' //同步之遠端資料夾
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

    //contents, 資料夾內全部項目: 檔案為內容, 資料夾為null
    let contents = (d) => Object.fromEntries(tree(d).map((v) => [v, v.endsWith('/') ? null : fs.readFileSync(`${d}/${v}`, 'utf8')]))

    //start, 建立夾具(actual為實際情形)、伺服器與已連線之實例; hooksOf(actual)回傳攔截函數
    let start = async (p, name, actual, hooks, client = {}) => {
        let c = prepareDirs(fdBase, name)
        put(c.fdSrv, 'keep.txt', 'keep')
        put(c.fdLocal, 'a.txt', 'A')
        put(c.fdLocal, 'sub/b.txt', 'B')
        if (actual === 'file') {
            put(c.fdSrv, 'd1/d2', 'FILE')
        }
        else if (actual !== 'missing') {
            put(c.fdSrv, 'd1/d2/old.txt', 'OLD')
        }
        let srv = await (p === 'FTP' ? h.ftpServer : h.sftpServer)({ fdRoot: c.fdSrv, hooks })
        let ftp = h.client(p, srv.port, { timeLimit: 5000, fdDownloadTemp: c.fdTemp, ...client })
        await resolved(ftp.conn(), 'conn')
        return { c, srv, ftp }
    }

    //check, 執行同步並核對: missing者建立並上傳, 其餘以msg拒絕而兩端不變; 兩者皆不動遠端既有之檔與本機檔
    let check = async ({ c, ftp }, ok, msg, fdTo = fd) => {
        let [s0, l0] = [contents(c.fdSrv), contents(c.fdLocal)]
        if (ok) {
            let r = await resolved(ftp.syncToRemote(c.fdLocal, fdTo), 'sync')
            assert.deepEqual(r, {
                num: 2,
                files: ['./d1/d2/a.txt', './d1/d2/sub/b.txt'].map((name) => ({ name, reason: 'no Remote file' })),
            })
            assert.deepEqual(contents(c.fdSrv), { ...s0, 'd1/': null, 'd1/d2/': null, 'd1/d2/a.txt': 'A', 'd1/d2/sub/': null, 'd1/d2/sub/b.txt': 'B' })
        }
        else {
            let e = await rejected(ftp.syncToRemote(c.fdLocal, fdTo), 'sync')
            assert.deepEqual(typeof e === 'string' ? e : e.message, msg)
            assert.deepEqual(contents(c.fdSrv), s0)
        }
        assert.deepEqual(contents(c.fdLocal), l0)
    }

    describe('FTP', function() {

        //replies, 列舉(STAT或LIST)之回覆
        let replies = ['450 No such file or directory', '550 No such file or directory', '550 Permission denied', '550 Failed', '553 Name not allowed', 'drop']

        //servers, 伺服器之種類: 列舉所用之指令與是否支援MLST
        let servers = [['STAT', true], ['STAT', false], ['LIST', true], ['LIST', false]]

        //hide, 無權限之資料夾其各查詢指令之回覆
        let hide = { denied: '550 Permission denied', vague: '550 Failed' }

        //hooksOf, list為列舉之指令, mlst為是否支援MLST, line為列舉同步之資料夾所得之回覆
        let hooksOf = (list, mlst, line, actual) => ({
            CMD: ({ cmd, arg, reply, destroy }) => {
                if (cmd === list && arg === fd) {
                    line === 'drop' ? destroy() : reply(line)
                    return true
                }
                if (cmd === 'STAT' && list === 'LIST') {
                    reply('502 not implemented')
                    return true
                }
                if (cmd === 'MLST' && !mlst) {
                    reply('500 unknown command')
                    return true
                }
                if (hide[actual] && ['MLST', 'SIZE', 'CWD'].includes(cmd) && arg === fd) {
                    reply(hide[actual])
                    return true
                }
                return false
            },
        })

        for (let [list, mlst] of servers) {
            for (let [actual, label] of [['missing', '不存在'], ['denied', '無權限'], ['vague', '無權限而回覆文字不明'], ['file', '是檔案']]) {
                for (let [i, line] of replies.entries()) {
                    let ok = actual === 'missing' && line !== 'drop'
                    it(`${list}${mlst ? '' : ', 不支援MLST'}: 列舉得[${line}], 實際${label}: ${ok ? '建立並上傳' : '以列舉之錯誤拒絕'}`, async function() {
                        let t = await start('FTP', `${list}-${mlst}-${actual}-${i}`, actual, hooksOf(list, mlst, line, actual))
                        await check(t, ok, line === 'drop' ? 'ftpLs: the connection to the server is closed (CLOSED)' : `ftpLs: the server request failed (${line.slice(0, 3)})`)
                        if (!ok) {
                            assert.deepEqual(t.srv.cmds.filter((v) => /^(stor|mkd|dele|rnfr) /i.test(v)), [])
                        }
                    })
                }
            }
        }

        it('確認時伺服器停滯: 仍以列舉之錯誤拒絕', async function() {
            let t = await start('FTP', 'stall', 'missing', { CMD: ({ cmd }) => cmd === 'MLST' }, { timeLimit: 400 })
            await check(t, false, 'ftpLs: the server request failed (450)')
        })

        it('上層資料夾列不出而各查詢皆只回不明之失敗: 查不出, 拒絕', async function() {
            let t = await start('FTP', 'blind', 'missing', {
                CMD: ({ cmd, arg, reply }) => (cmd === 'STAT' || (['MLST', 'CWD'].includes(cmd) && arg !== '/')) && (reply('550 Failed'), true),
            })
            await check(t, false, 'ftpLs: the server request failed (550)')
        })

        for (let mlst of [true, false]) {
            for (let tail of ['', '/']) {
                it(`無權限之資料夾, 而上層之清單不列出它${mlst ? '' : ', 不支援MLST'}${tail ? ', 目標以/結尾' : ''}: 查詢之回覆為拒絕存取, 以列舉之錯誤拒絕`, async function() {
                    let t = await start('FTP', `hidden-${mlst}-${tail.length}`, 'folder', {
                        CMD: ({ cmd, arg, reply, replyRaw }) => {
                            if (cmd === 'MLST' && !mlst) {
                                reply('500 unknown command')
                                return true
                            }
                            if (arg.replace(/\/+$/, '') === fd) {
                                reply('550 Permission denied')
                                return true
                            }
                            return cmd === 'STAT' && arg === './d1' && (replyRaw(Buffer.from('211-Status:\r\n211 End\r\n')), true)
                        },
                    })
                    await check(t, false, 'ftpLs: the server request failed (550)', `${fd}${tail}`)
                    assert.deepEqual(t.srv.cmds.filter((v) => /^(stor|mkd|dele|rnfr) /i.test(v)), [])
                })
            }
        }

        it('已cwd者以工作資料夾為準, 確認後工作資料夾不變', async function() {
            let t = await start('FTP', 'cwd', 'missing', { CMD: ({ cmd, reply }) => cmd === 'MLST' && (reply('502 no'), true) })
            fs.mkdirSync(`${t.c.fdSrv}/w`)
            await resolved(t.ftp.cwd('w'), 'cwd')
            assert.deepEqual((await resolved(t.ftp.syncToRemote(t.c.fdLocal, './n'), 'sync')).num, 2)
            assert.deepEqual(tree(t.c.fdSrv), ['keep.txt', 'w/', 'w/n/', 'w/n/a.txt', 'w/n/sub/', 'w/n/sub/b.txt'])
        })

    })

    describe('SFTP', function() {

        for (let [actual, label, codeStat] of [['missing', '不存在', 2], ['denied', '無權限(查詢亦被拒)', 3], ['folder', '無權限(查得到而不能列舉)', null], ['file', '是檔案', null], ['missing', '查不出(查詢回一般失敗)', 4]]) {
            for (let code of [2, 3, 4, 'drop']) {
                let ok = actual === 'missing' && codeStat === 2 && code !== 'drop'
                it(`列舉得[${code}], 實際${label}: ${ok ? '建立並上傳' : '以列舉之錯誤拒絕'}`, async function() {
                    let t = await start('SFTP', `${actual}-${codeStat}-${code}`, actual, {
                        OPENDIR: ({ client, path, respond, fail }) => {
                            if (path !== fd) {
                                respond()
                                return
                            }
                            code === 'drop' ? client.end() : fail(code)
                        },
                        STAT: ({ path, respond, fail }) => path === fd && codeStat !== null && !ok ? fail(codeStat) : respond(),
                    })
                    await check(t, ok, code === 'drop' ? 'ftpLs: the connection to the server is closed (CLOSED)' : `ftpLs: the server request failed (${code})`)
                    if (!ok) {
                        assert.deepEqual(t.srv.ops, [])
                    }
                })
            }
        }

        for (let tail of ['', '/']) {
            it(`該路徑為懸空之連結(跟隨連結之查詢回不存在; 路徑以/結尾者, 不跟隨連結之查詢亦跟隨)${tail ? ', 目標以/結尾' : ''}: 拒絕`, async function() {
                let t = await start('SFTP', `dangling-${tail.length}`, 'missing', {
                    STAT: ({ name, path, respond, fail }) => {
                        if (name === 'LSTAT' && path === fd) {
                            fs.mkdirSync(`${t.c.fdSrv}/d1/d2`, { recursive: true }) //以存在之項目代表連結本身
                            respond()
                            fs.rmSync(`${t.c.fdSrv}/d1`, { recursive: true })
                            return
                        }
                        path.replace(/\/+$/, '') === fd ? fail(2) : respond()
                    },
                })
                await check(t, false, 'ftpLs: the server request failed (2)', `${fd}${tail}`)
                assert.deepEqual(t.srv.ops, [])
            })
        }

        it('已cwd者以工作資料夾為準', async function() {
            let t = await start('SFTP', 'cwd', 'missing', {})
            fs.mkdirSync(`${t.c.fdSrv}/w`)
            await resolved(t.ftp.cwd('w'), 'cwd')
            assert.deepEqual((await resolved(t.ftp.syncToRemote(t.c.fdLocal, './n'), 'sync')).num, 2)
            assert.deepEqual(tree(t.c.fdSrv), ['keep.txt', 'w/', 'w/n/', 'w/n/a.txt', 'w/n/sub/', 'w/n/sub/b.txt'])
        })

    })

    for (let p of ['FTP', 'SFTP']) {

        it(`${p}: 只適用於所給之資料夾, 其子資料夾列舉失敗者整批拒絕而不傳輸`, async function() {
            let hooks = p === 'FTP'
                ? { CMD: ({ cmd, arg, reply }) => arg === `${fd}/gone` && (reply('550 No such file or directory'), true) }
                : { OPENDIR: ({ path, respond, fail }) => path === `${fd}/gone` ? fail(2) : respond(), STAT: ({ path, respond, fail }) => path === `${fd}/gone` ? fail(2) : respond() }
            let t = await start(p, `child-${p}`, 'folder', hooks)
            fs.mkdirSync(`${t.c.fdSrv}/d1/d2/gone`)
            await check(t, false, `ftpLs: the server request failed (${p === 'FTP' ? 550 : 2})`)
        })

        for (let tail of ['/', '//']) {
            it(`${p}: 目標以${tail}結尾者同不加者, 建立並上傳`, async function() {
                let t = await start(p, `tail-${p}-${tail.length}`, 'missing', {})
                await check(t, true, '', `${fd}${tail}`)
            })
        }

        it(`${p}: 本機資料夾為空者不上傳, 不建立遠端資料夾`, async function() {
            let t = await start(p, `empty-${p}`, 'missing', {})
            fs.mkdirSync(`${t.c.fd}/none`)
            assert.deepEqual(await resolved(t.ftp.syncToRemote(`${t.c.fd}/none`, fd), 'sync'), { num: 0, files: [] })
            assert.deepEqual(tree(t.c.fdSrv), ['keep.txt'])
        })

        it(`${p}: 上層為檔案者上傳時拒絕, 該檔不變`, async function() {
            let t = await start(p, `under-file-${p}`, 'missing', {})
            put(t.c.fdSrv, 'd1', 'FILE')
            let s0 = contents(t.c.fdSrv)
            await rejected(t.ftp.syncToRemote(t.c.fdLocal, fd), 'sync')
            assert.deepEqual(contents(t.c.fdSrv), s0)
        })

        it(`${p}: ls與syncToLocal對不存在之資料夾照舊拒絕, 本機既有之檔不變`, async function() {
            let t = await start(p, `down-${p}`, 'missing', {})
            let msg = `ftpLs: the server request failed (${p === 'FTP' ? 450 : 2})`
            let l0 = contents(t.c.fdLocal)
            assert.deepEqual((await rejected(t.ftp.ls(fd), 'ls')).message, msg)
            assert.deepEqual((await rejected(t.ftp.syncToLocal(fd, t.c.fdLocal), 'sync')).message, msg)
            assert.deepEqual(contents(t.c.fdLocal), l0)
        })

        it(`${p}: 確認所用之查詢計入觀察回調之階段ls`, async function() {
            let on = false
            let hooks = p === 'FTP' ? { CMD: ({ cmd }) => on && cmd === 'MLST' } : { STAT: ({ respond }) => on || respond() }
            let t = await start(p, `trace-${p}`, 'missing', hooks, { timeLimit: 400 })
            on = true
            let rec = recorder()
            await rejected(t.ftp.syncToRemote(t.c.fdLocal, fd, null, { onTrace: rec.onTrace }), 'sync')
            assert.deepEqual(rec.evs, [{ type: 'timeout', timeLimit: 400, stage: 'ls' }])
        })

    }

})
