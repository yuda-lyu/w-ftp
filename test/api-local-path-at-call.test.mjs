import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { spawn } from 'child_process'
import assert from 'assert/strict'
import { gate, signal } from './lib/dlTestKit.mjs'
import { prepareDirs, put, tree, harness, resolved } from './lib/connTestKit.mjs'
import w from 'wsemi'


//本機路徑與單次設定以呼叫當時為準(規則R-FS-03): 呼叫後切換工作目錄、改動opt皆不影響本次; 以假伺服器重現
//  切換工作目錄之案以子行程執行(lib/clientChdir.mjs), 不改動測試行程之工作目錄
describe('api-local-path-at-call', function() {

    let fdBase = './test/_tmp/api-local-path-at-call'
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

    //fpClient
    let fpClient = path.join(path.dirname(fileURLToPath(import.meta.url)), 'lib', 'clientChdir.mjs')

    //runChild, 執行子行程, 回傳其最後一行之JSON; 逾30秒強制結束而拋錯
    let runChild = (o) => new Promise((resolve, reject) => {
        let child = spawn(process.execPath, [fpClient, JSON.stringify(o)], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
        let out = ''
        child.stdout.on('data', (d) => {
            out += d
        })
        child.stderr.on('data', (d) => {
            out += d
        })
        let t = setTimeout(() => child.kill('SIGKILL'), 30000)
        child.on('close', () => {
            clearTimeout(t)
            try {
                resolve(JSON.parse(out.trim().split('\n').pop()))
            }
            catch (err) {
                reject(new Error(`unexpected output of the child process: ${out}`))
            }
        })
    })

    //fill, 甲乙兩夾之內容: 來源與目標同名而內容相異(大小相同)
    let fill = (fd, tag) => {
        put(fd, 'up.txt', `up-${tag}`)
        put(fd, 'src/s.txt', `src-${tag}`)
        put(fd, 'out/a.txt', `out-${tag}`)
        put(fd, 'sync/t.txt', `sync-old-${tag}`)
        if (tag === 'A') { //暫存區只有甲夾有, 用到乙夾者會於該處建立而現形
            put(fd, 'tmpdl/keep.txt', 'keep')
        }
    }

    //contents, 資料夾內全部檔案之{ 相對路徑: 內容 }
    let contents = (fd) => Object.fromEntries(tree(fd).filter((v) => !v.endsWith('/')).map((v) => [v, fs.readFileSync(`${fd}/${v}`, 'utf8')]))

    //ops, 各操作: 結果值、甲夾應有之改變、伺服器端應有之改變、進度回調之fpLocal(同步時為本套件組出之絕對路徑, 不列)
    let ops = {
        download: { r: 'ok', a: { 'out/a.txt': 'abc' }, srv: {}, cb: './out/a.txt' },
        upload: { r: 'ok', a: {}, srv: { 'up.txt': 'up-A' }, cb: './up.txt' },
        syncToLocal: { r: 1, a: { 'sync/t.txt': 'TREE' }, srv: {} },
        syncToRemote: { r: 1, a: {}, srv: { 'dst/s.txt': 'src-A' } },
    }

    for (let p of ['FTP', 'SFTP']) {
        for (let op of Object.keys(ops)) {
            for (let [label, o] of [
                ['相對路徑', {}],
                ['絕對路徑', { abs: true }],
                ...(/download|syncToLocal/.test(op) ? [['相對路徑, 暫存區給於建立實例時', { inst: true }]] : []),
            ]) {
                it(`${p} ${op}: 呼叫後立即切換工作目錄(${label}), 讀寫皆在呼叫時之資料夾, 他處之同名項目不變`, async function() {
                    let c = prepareDirs(fdBase, `${p}-${op}-${label.length}`)
                    let [fdA, fdB] = [`${c.fd}/A`, `${c.fd}/B`].map((v) => path.resolve(v))
                    fill(fdA, 'A')
                    fill(fdB, 'B')
                    put(c.fdSrv, 'a.txt', 'abc')
                    put(c.fdSrv, 'tree/t.txt', 'TREE')
                    fs.mkdirSync(`${c.fdSrv}/dst`)
                    let [a0, b0, s0] = [contents(fdA), contents(fdB), contents(c.fdSrv)]
                    let [ta, tb] = [tree(fdA), tree(fdB)]
                    let srv = await (p === 'FTP' ? h.ftpServer : h.sftpServer)({ fdRoot: c.fdSrv })
                    let res = await runChild({ transportation: p, port: srv.port, fdA, fdB, op, ...o })
                    assert.deepEqual(res.r, ops[op].r)
                    assert.deepEqual(contents(fdA), { ...a0, ...ops[op].a })
                    assert.deepEqual(contents(c.fdSrv), { ...s0, ...ops[op].srv })
                    assert.deepEqual(contents(fdB), b0)
                    assert.deepEqual([tree(fdA), tree(fdB)], [ta, tb], '不得留下任何暫存檔')
                    if (ops[op].cb) {
                        assert.deepEqual(res.fpLocalCb, o.abs ? path.join(fdA, ops[op].cb) : ops[op].cb, '進度回調仍給使用者傳入之值')
                    }
                })
            }
        }
    }

    //held, 使SFTP伺服器扣住第一個查詢(download、upload之後續階段皆在其後), 回傳{ c, ftp, sg, go }
    let held = async (name) => {
        let go = gate()
        let sg = signal()
        let c = prepareDirs(fdBase, name)
        put(c.fdSrv, 'a.txt', 'abc')
        put(c.fdLocal, 'up.txt', 'up')
        let STAT = ({ respond }) => {
            sg.fire()
            return go.wait().then(() => respond())
        }
        let srv = await h.sftpServer({ fdRoot: c.fdSrv, hooks: { STAT } })
        let ftp = h.client('SFTP', srv.port, { timeLimit: 8000, fdDownloadTemp: c.fdTemp })
        await resolved(ftp.conn(), 'conn')
        return { c, ftp, sg, go }
    }

    //ops2, 帶單次設定之操作
    let ops2 = {
        download: { run: (ftp, c, o) => ftp.download('./a.txt', `${c.fdLocal}/a.txt`, null, o), useTemp: true },
        upload: { run: (ftp, c, o) => ftp.upload(`${c.fdLocal}/up.txt`, './up.txt', null, o) },
        syncToLocal: { run: (ftp, c, o) => ftp.syncToLocal('.', `${c.fdLocal}/sync`, null, o), useTemp: true },
        syncToRemote: { run: (ftp, c, o) => ftp.syncToRemote(c.fdLocal, '.', null, o) },
    }

    for (let op of Object.keys(ops2)) {
        it(`SFTP ${op}: 呼叫後改動opt不影響本次(暫存區與觀察回調以呼叫時為準)`, async function() {
            let { c, ftp, sg, go } = await held(`opt-${op}`)
            let evs = []
            let evsLate = []
            let opt = { fdDownloadTemp: `${c.fd}/t1`, onTrace: (e) => evs.push(e.type) }
            let p = ops2[op].run(ftp, c, opt)
            opt.fdDownloadTemp = ''
            opt.onTrace = (e) => evsLate.push(e.type)
            await sg.wait()
            go.open()
            await resolved(p, op)
            assert.ok(evs.length > 0)
            assert.deepEqual(evsLate, [])
            assert.deepEqual([fs.existsSync(`${c.fd}/t1`), fs.existsSync(c.fdTemp)], [ops2[op].useTemp === true, false])
        })

        it(`SFTP ${op}: opt以存取器給值且第二次讀取回不同值者, 只用第一次之值`, async function() {
            let { c, ftp, go } = await held(`getter-${op}`)
            go.open()
            let n = { fdDownloadTemp: 0, onTrace: 0 }
            let evs = []
            let evsLate = []
            let opt = {}
            Object.defineProperty(opt, 'fdDownloadTemp', { enumerable: true, get: () => n.fdDownloadTemp++ === 0 ? `${c.fd}/t1` : 0 })
            Object.defineProperty(opt, 'onTrace', { enumerable: true, get: () => n.onTrace++ === 0 ? (e) => evs.push(e.type) : (e) => evsLate.push(e.type) })
            await resolved(ops2[op].run(ftp, c, opt), op)
            assert.ok(evs.length > 0)
            assert.deepEqual(evsLate, [])
            assert.deepEqual(n.onTrace, 1)
            assert.deepEqual([fs.existsSync(`${c.fd}/t1`), fs.existsSync(c.fdTemp)], [ops2[op].useTemp === true, false])
        })
    }

})
