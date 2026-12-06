import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { spawn } from 'child_process'
import assert from 'assert'
import w from 'wsemi'
import fakeFtpServer from './lib/fakeFtpServer.mjs'
import fakeSftpServer from './lib/fakeSftpServer.mjs'
import { assertFile } from './lib/dlTestKit.mjs'
import { genBytes } from './lib/ulTestKit.mjs'


//下載之進度回調(cbProcess)拋錯不得使行程中止(排程第951項N5/FT19, 比照上傳端之「回調拋錯忽略」; FTP與SFTP, 子行程)
//規格: 使用端之cbProcess拋錯不影響傳輸: 下載照常完成(檔案內容完整)、其後之進度仍照常通知(拋錯只被忽略)、行程不因未捕捉之例外中止.
//  改前缺陷: FTP於數據socket之'data'事件、SFTP於ssh2之step回調內呼叫cbProcess, 拋錯成為未捕捉之例外而使行程中止(下載未完成)
describe('api-download-cb-throw', function() {

    let fdBase = './test/_tmp/download-cb-throw'
    let fpClient = path.join(path.dirname(fileURLToPath(import.meta.url)), 'lib', 'clientDlCbThrow.mjs')

    //content, 逐位元組相異之合成內容(約400 KiB, 多個傳輸區塊)
    let content = genBytes(400 * 1024 + 13, 5)

    before(function() {
        w.fsDeleteFolder(fdBase)
    })

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    //runChild, 執行子行程(非同步spawn, 父行程之伺服器須能回應), 逾30秒強制結束並回exited=false
    let runChild = (args) => {
        return new Promise((resolve) => {
            let child = spawn(process.execPath, [fpClient, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
            let out = ''
            child.stdout.on('data', (d) => {
                out += d.toString()
            })
            child.stderr.on('data', (d) => {
                out += d.toString()
            })
            let watchdog = setTimeout(() => {
                child.kill('SIGKILL')
                resolve({ exited: false, code: null, out })
            }, 30000)
            child.on('exit', (code) => {
                clearTimeout(watchdog)
                resolve({ exited: true, code, out })
            })
        })
    }

    for (let proto of ['FTP', 'SFTP']) {

        describe(proto, function() {

            let start = async (name) => {
                let fd = `${fdBase}/${proto}-${name}`
                let fdSrv = `${fd}/srv`
                fs.mkdirSync(fdSrv, { recursive: true })
                fs.writeFileSync(`${fdSrv}/big.bin`, content)
                let srv = proto === 'FTP' ? await fakeFtpServer({ fdRoot: fdSrv }) : await fakeSftpServer({ fdRoot: fdSrv })
                return { fd, srv }
            }

            it('download: cbProcess每次皆拋錯, 子行程照常完成(離開碼0), 檔案內容完整, 回調仍被多次通知(改前: 行程因未捕捉之例外中止)', async function() {
                let { fd, srv } = await start('dl')
                try {
                    let fpLocal = `${fd}/out/big.bin`
                    let r = await runChild([proto, String(srv.port), 'download', `${fd}/temp`, 'big.bin', fpLocal])
                    assert.ok(r.exited, `子行程未自行退出: ${r.out}`)
                    assert.strict.deepEqual(r.code, 0, r.out)
                    assert.ok(r.out.includes('flow done'), r.out)
                    assert.ok(r.out.includes('download: ok'), r.out)
                    assert.ok(r.out.includes('cb calls more than once: true'), r.out)
                    assert.ok(!r.out.includes('cb-boom'), `回調之錯誤不得外洩為未捕捉之例外: ${r.out}`)
                    assertFile(fpLocal, content, '下載內容須完整')
                }
                finally {
                    await srv.close()
                }
            })

            it('syncToLocal: cbProcess每次皆拋錯, 子行程照常完成, 各檔內容完整(改前: 行程因未捕捉之例外中止)', async function() {
                let { fd, srv } = await start('sync')
                try {
                    let fdLocal = `${fd}/outsync`
                    let r = await runChild([proto, String(srv.port), 'sync', `${fd}/temp`, '.', fdLocal])
                    assert.ok(r.exited, `子行程未自行退出: ${r.out}`)
                    assert.strict.deepEqual(r.code, 0, r.out)
                    assert.ok(r.out.includes('flow done'), r.out)
                    assert.ok(r.out.includes('sync num: 1'), r.out)
                    assert.ok(!r.out.includes('cb-boom'), r.out)
                    assertFile(`${fdLocal}/big.bin`, content, '同步下載內容須完整')
                }
                finally {
                    await srv.close()
                }
            })

        })

    }

})
