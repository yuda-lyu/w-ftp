import assert from 'assert'
import w from 'wsemi'
import WFtp from '../src/WFtp.mjs'
import { prepareDirs, put, harness, resolved } from './lib/connTestKit.mjs'


//WFtp建構設定之transportation未給時取'FTP'(真實WFtp經假FTP伺服器): undefined、null、鍵不存在皆為未給
//規格(跨套件規格輸入參數之檢測機制§4 V5「各鍵undefined、null取預設」, 主控2026-12-02裁定第795項; JSDoc: opt.transportation預設'FTP'):
//  未給時走FTP協定(伺服器收到USER與PASS, pwd回傳FTP之回應物件而非SFTP之字串); 給了而無效者之處置不變(見unit-conn-opt)
describe('api-transportation-default', function() {

    let fdBase = './test/_tmp/api-transportation-default'
    let TL = 8000
    let h = harness()

    afterEach(async function() {
        await h.cleanup()
    })

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    let cases = [
        ['undefined', (o) => ({ ...o, transportation: undefined })],
        ['null', (o) => ({ ...o, transportation: null })],
        ['鍵不存在', (o) => ({ ...o })],
    ]

    for (let [label, make] of cases) {

        it(`transportation為${label}: 取FTP, 對FTP伺服器conn成功且走FTP協定(收到USER與PASS), 可列舉與下載`, async function() {
            let c = prepareDirs(fdBase, `ftp-${label === '鍵不存在' ? 'absent' : label}`)
            put(c.fdSrv, 'a.txt', 'a-body')
            let srv = await h.ftpServer({ fdRoot: c.fdSrv })
            let ftp = WFtp(make({ hostname: '127.0.0.1', port: srv.port, username: 'u1', password: 'p1', timeLimit: TL, fdDownloadTemp: c.fdTemp }))
            h.track(() => ftp.quit())
            await resolved(ftp.conn(), 'conn')
            let r = await resolved(ftp.pwd(), 'pwd')
            assert.strict.ok(typeof r === 'object' && r !== null, 'FTP之pwd回傳回應物件(SFTP為字串)')
            assert.strict.ok(srv.cmds.some((l) => /^USER /i.test(l)) && srv.cmds.includes('PASS'), '伺服器須收到FTP之登入指令')
            let fps = await resolved(ftp.ls('.'), 'ls')
            assert.strict.ok(fps.some((f) => f.name === 'a.txt'), 'ls須列出a.txt')
            let rd = await resolved(ftp.download('./a.txt', `${c.fdLocal}/a.txt`), 'download')
            assert.strict.deepEqual(rd, 'ok')
        })

    }

})
