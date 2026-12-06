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


//進度回調(cbProcess)為非同步而拒絕時, 不得產生未處理之rejection(排程第951項續輪, 規則R-DL-11; FTP與SFTP, 子行程)
//規格: 使用端之cbProcess拋錯(同步)或回傳rejected promise(async函數拋錯、回傳Promise.reject、thenable之then拋錯或取then拋錯)一律忽略:
//  不影響傳輸(內容完整)、其後之進度仍照常通知、行程不因unhandledRejection(Node預設使行程中止)而中止.
//  改前缺陷: 下載與上傳端皆只以try/catch包住同步呼叫, 回傳之rejected promise無人處理而成為unhandledRejection
describe('api-cb-async-reject', function() {

    let fdBase = './test/_tmp/cb-async-reject'
    let fpClient = path.join(path.dirname(fileURLToPath(import.meta.url)), 'lib', 'clientCbAsync.mjs')

    //content, 逐位元組相異之合成內容(約400 KiB, 多個傳輸區塊)
    let content = genBytes(400 * 1024 + 13, 5)

    before(function() {
        w.fsDeleteFolder(fdBase)
    })

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    //runChild, 非同步spawn(父行程之伺服器須能回應), 逾30秒強制結束並回exited=false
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

    //cases, 協定 × 操作 × 回調形狀: 各操作至少一種非同步拒絕形狀; 下載與上傳另涵蓋全部形狀
    let kinds = ['async-throw', 'returns-rejected', 'thenable-throws', 'then-getter-throws']
    let modes = ['download', 'upload', 'syncToLocal', 'syncToRemote']

    for (let proto of ['FTP', 'SFTP']) {

        describe(proto, function() {

            //start, fd/srv為伺服器根目錄(含big.bin), fd/local為本機來源(含up.bin)
            let start = async (name) => {
                let fd = `${fdBase}/${proto}-${name}`
                let fdSrv = `${fd}/srv`
                let fdLocal = `${fd}/local`
                fs.mkdirSync(fdSrv, { recursive: true })
                fs.mkdirSync(fdLocal, { recursive: true })
                fs.writeFileSync(`${fdSrv}/big.bin`, content)
                fs.writeFileSync(`${fdLocal}/up.bin`, content)
                let srv = proto === 'FTP' ? await fakeFtpServer({ fdRoot: fdSrv }) : await fakeSftpServer({ fdRoot: fdSrv })
                return { fd, fdSrv, fdLocal, srv }
            }

            //args, 各操作之子行程引數與成功後之驗證
            let plan = (mode, c) => {
                if (mode === 'download') {
                    let fpLocal = `${c.fd}/out/big.bin`
                    return { a: 'big.bin', b: fpLocal, verify: () => assertFile(fpLocal, content, '下載內容須完整'), num: 'ok' }
                }
                if (mode === 'upload') {
                    return { a: `${c.fdLocal}/up.bin`, b: 'up-remote.bin', verify: () => assertFile(`${c.fdSrv}/up-remote.bin`, content, '上傳內容須完整'), num: 'ok' }
                }
                if (mode === 'syncToLocal') {
                    let fdOut = `${c.fd}/outsync`
                    return { a: '.', b: fdOut, verify: () => assertFile(`${fdOut}/big.bin`, content, '同步下載內容須完整'), num: '1' }
                }
                //syncToRemote: 本機資料夾含up.bin; 遠端根目錄已有big.bin(不在本機, 不影響), 上傳up.bin
                return { a: c.fdLocal, b: '.', verify: () => assertFile(`${c.fdSrv}/up.bin`, content, '同步上傳內容須完整'), num: '1' }
            }

            for (let mode of modes) {

                //下載與上傳涵蓋全部形狀; 同步各取一種(同步之cb包裝層另有保護, 見R-DL-11)
                for (let kind of (mode === 'download' || mode === 'upload' ? kinds : ['async-throw'])) {

                    it(`${mode}: cbProcess為[${kind}]時, 子行程照常完成(離開碼0), 傳輸內容完整, 回調仍被多次通知, 無unhandledRejection(改前: 行程因未處理之rejection中止)`, async function() {
                        let c = await start(`${mode}-${kind}`)
                        try {
                            let p = plan(mode, c)
                            let r = await runChild([proto, String(c.srv.port), mode, kind, `${c.fd}/temp`, p.a, p.b])
                            assert.ok(r.exited, `子行程未自行退出: ${r.out}`)
                            assert.ok(!r.out.includes('UNHANDLED'), `回調之rejection不得成為unhandledRejection: ${r.out}`)
                            assert.ok(!r.out.includes('cb-async-boom'), `回調之錯誤不得外洩: ${r.out}`)
                            assert.strict.deepEqual(r.code, 0, r.out)
                            assert.ok(r.out.includes('flow done'), r.out)
                            assert.ok(r.out.includes(`${mode}: ${p.num}`), r.out)
                            assert.ok(r.out.includes('cb calls more than once: true'), r.out)
                            p.verify()
                        }
                        finally {
                            await c.srv.close()
                        }
                    })

                }

            }

        })

    }

})
