import fs from 'fs'
import assert from 'assert'
import w from 'wsemi'
import WFtp from '../src/WFtp.mjs'
import { settleWithin } from './lib/dlTestKit.mjs'
import { prepareDirs, put, harness, resolved } from './lib/connTestKit.mjs'


//失敗訊息不回顯輸入值(輸入參數之檢測機制規格V19、V20; 規則R-MSG-01): 建構設定、download與upload之路徑參數、同步之本機資料夾,
//  無效時以固定訊息(V19: invalid <名稱>: must be <種類>)拒絕, 狀態訊息不帶路徑; 訊息以完全相等斷言, 另以標記值斷言不出現
describe('api-error-echo', function() {

    let fdBase = './test/_tmp/api-error-echo'
    let SECRET = 'S3cretValue'
    let TL = 4000

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    //objSecret, 轉字串即帶標記值之非字串值(若訊息內插輸入值, 標記值會出現)
    let objSecret = () => ({ toString: () => SECRET })

    describe('建構設定', function() {

        let base = (t) => ({ transportation: t, hostname: '127.0.0.1', username: 'u1', password: 'p1' })

        let thrown = (opt) => {
            try {
                WFtp(opt)
            }
            catch (err) {
                return { name: err.name, message: err.message }
            }
            return { name: 'none', message: 'constructed' }
        }

        for (let t of ['FTP', 'SFTP']) {

            for (let key of ['hostname', 'username', 'password']) {

                it(`${t}: opt.${key}非有效字串時拋固定訊息, 不回顯值`, function() {
                    let rs = [objSecret(), [SECRET], 12345, '', undefined, null].map((v) => thrown({ ...base(t), [key]: v }))
                    for (let r of rs) {
                        assert.strict.deepEqual(r, { name: 'Error', message: `invalid opt.${key}: must be a non-empty string` })
                    }
                })

            }

        }

        it('opt.transportation非FTP或SFTP時拋固定訊息, 不回顯值', function() {
            for (let v of [SECRET, objSecret(), 'ftp', '']) {
                assert.strict.deepEqual(thrown({ ...base('FTP'), transportation: v }), { name: 'Error', message: `invalid opt.transportation: must be one of 'FTP', 'SFTP'` })
            }
        })

        it('opt.transportation為undefined或null視為未給(規格V5), 不拋錯', function() {
            for (let v of [undefined, null]) {
                assert.strict.deepEqual(thrown({ ...base('FTP'), transportation: v }), { name: 'none', message: 'constructed' })
            }
        })

    })

    for (let proto of ['FTP', 'SFTP']) {

        describe(`${proto} 操作之失敗訊息`, function() {

            let h = null
            let c = null
            let srv = null
            let ftp = null

            before(async function() {
                h = harness()
                c = prepareDirs(fdBase, proto)
                put(c.fdSrv, `${SECRET}/dir/in.txt`, 'in')
                put(c.fdSrv, `${SECRET}.bin`, 'payload')
                put(c.fdLocal, 'up.bin', 'upload body')
                srv = proto === 'FTP' ? await h.ftpServer({ fdRoot: c.fdSrv }) : await h.sftpServer({ fdRoot: c.fdSrv })
                ftp = h.client(proto, srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp })
                await resolved(ftp.conn(), 'conn')
            })

            after(async function() {
                await h.cleanup()
            })

            let outcome = async (p) => {
                let r = await settleWithin(Promise.resolve().then(p), 8000)
                assert.ok(r.settled && !r.ok, 'must reject')
                return String(r.err)
            }

            let bad = () => [undefined, null, 0, 123, '', [SECRET], objSecret()]

            it('download之fpRemote非有效字串', async function() {
                for (let v of bad()) {
                    assert.strict.deepEqual(await outcome(() => ftp.download(v, `${c.fdLocal}/x.bin`)), 'ftpDownload: invalid fpRemote: must be a non-empty string')
                }
            })

            it('download之fpLocal非有效字串', async function() {
                for (let v of bad()) {
                    assert.strict.deepEqual(await outcome(() => ftp.download('a.txt', v)), 'ftpDownload: invalid fpLocal: must be a non-empty string')
                }
            })

            it('upload之fpRemote非有效字串', async function() {
                for (let v of bad()) {
                    assert.strict.deepEqual(await outcome(() => ftp.upload(`${c.fdLocal}/up.bin`, v)), 'ftpUpload: invalid fpRemote: must be a non-empty string')
                }
            })

            it('upload之fpLocal非有效字串', async function() {
                for (let v of bad()) {
                    assert.strict.deepEqual(await outcome(() => ftp.upload(v, 't.bin')), 'ftpUpload: invalid fpLocal: must be a non-empty string')
                }
            })

            it('upload之fpLocal含NUL: 以固定訊息reject(判定同download之fpLocal, wsemi chkPath), 不回顯路徑', async function() {
                for (let v of [`${c.fdLocal}/${SECRET}\0.bin`, '\0']) {
                    assert.strict.deepEqual(await outcome(() => ftp.upload(v, 't.bin')), 'ftpUpload: invalid fpLocal: must not contain a NUL character')
                }
            })

            it('upload之fpLocal不存在或為資料夾: 不回顯路徑', async function() {
                for (let v of [`${c.fdLocal}/${SECRET}.none`, c.fdLocal]) {
                    assert.strict.deepEqual(await outcome(() => ftp.upload(v, 't.bin')), 'ftpUpload: fpLocal is not a file')
                }
            })

            it('download之遠端不是檔案(不存在、為資料夾): 不回顯路徑', async function() {
                for (let v of [`${SECRET}.none`, `${SECRET}/dir`]) {
                    assert.strict.deepEqual(await outcome(() => ftp.download(v, `${c.fdLocal}/y.bin`)), 'ftpDownload: fpRemote is not a file')
                }
                assert.strict.deepEqual(fs.existsSync(`${c.fdLocal}/y.bin`), false)
            })

            it('syncToRemote之fdLocal不是資料夾: 不回顯路徑', async function() {
                for (let v of [`${c.fdLocal}/${SECRET}.none`, `${c.fdLocal}/up.bin`, objSecret()]) {
                    assert.strict.deepEqual(await outcome(() => ftp.syncToRemote(v, '.')), 'ftpSyncToRemote: fdLocal is not a folder')
                }
            })

            it('syncToLocal之fdLocal無法成為資料夾(既為檔案): 不回顯路徑', async function() {
                //規格(規則R-FS-02): 本機資料夾建不出者及早以固定訊息失敗(原於其後以'fdLocal is not a folder'呈現)
                assert.strict.deepEqual(await outcome(() => ftp.syncToLocal('.', `${c.fdLocal}/up.bin`)), 'Error: ftpSyncToLocal: can not create fdLocal')
            })

        })

    }

    describe('FTP取不到遠端大小', function() {

        let h = null
        beforeEach(function() {
            h = harness()
        })
        afterEach(async function() {
            await h.cleanup()
        })

        it('SIZE失敗之下載訊息不回顯路徑', async function() {
            let c = prepareDirs(fdBase, 'size')
            put(c.fdSrv, `${SECRET}.bin`, 'payload')
            let srv = await h.ftpServer({ fdRoot: c.fdSrv, hooks: { SIZE: ({ reply }) => reply('550 no size') } })
            let ftp = h.client('FTP', srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp })
            await resolved(ftp.conn(), 'conn')
            let r = await settleWithin(ftp.download(`${SECRET}.bin`, `${c.fdLocal}/z.bin`), 8000)
            assert.strict.deepEqual([r.ok, String(r.err)], [false, 'ftpDownload: can not get the size of file fpRemote'])
        })

    })

})
