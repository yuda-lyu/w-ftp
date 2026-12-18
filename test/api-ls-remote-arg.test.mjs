import assert from 'assert'
import w from 'wsemi'
import { settleWithin } from './lib/dlTestKit.mjs'
import { prepareDirs, put, harness, resolved } from './lib/connTestKit.mjs'


//ls之fdRemote為非必填參數(預設'.'): 未給(undefined、null)取預設; 給了須為非空之原始字串(dspec 輸入參數之檢測機制 S1), 不轉字串, 兩協定一致(規則R-ARG-01)
describe('api-ls-remote-arg', function() {

    let fdBase = './test/_tmp/api-ls-remote-arg'
    let TL = 4000
    let msg = 'ftpLs: invalid fdRemote: must be a non-empty string'

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    let prepare = (name) => {
        let c = prepareDirs(fdBase, name)
        put(c.fdSrv, 'sub/in.txt', 'x')
        put(c.fdSrv, '2024/in.txt', 'x')
        put(c.fdSrv, 'top.txt', 'x')
        return c
    }

    let names = (r) => r.map((v) => v.name).sort()

    let sent = (tr, srv, n) => (tr === 'FTP' ? srv.cmds.slice(n) : srv.reqs.slice(n))
    let mark = (tr, srv) => (tr === 'FTP' ? srv.cmds.length : srv.reqs.length)

    let protocols = ['FTP', 'SFTP']
    protocols.forEach((tr) => {

        describe(tr, function() {

            let h = null
            beforeEach(function() {
                h = harness()
            })
            afterEach(async function() {
                await h.cleanup()
            })

            let connected = async (name) => {
                let c = prepare(`${tr}-${name}`)
                let srv = tr === 'FTP' ? await h.ftpServer({ fdRoot: c.fdSrv }) : await h.sftpServer({ fdRoot: c.fdSrv })
                let ftp = h.client(tr, srv.port, { timeLimit: TL })
                await resolved(ftp.conn(), 'conn')
                await resolved(ftp.ls(), 'warm')
                return { c, srv, ftp }
            }

            it('未給、undefined、null取預設「.」(列舉目前資料夾), 非空字串照常列舉', async function() {
                let { ftp } = await connected('def')
                let rs = []
                for (let call of [() => ftp.ls(), () => ftp.ls(undefined), () => ftp.ls(null)]) {
                    rs.push(names(await resolved(call(), 'ls')))
                }
                assert.strict.deepEqual(rs, [['2024', 'sub', 'top.txt'], ['2024', 'sub', 'top.txt'], ['2024', 'sub', 'top.txt']])
                assert.strict.deepEqual(names(await resolved(ftp.ls('sub'), 'ls sub')), ['in.txt'])
            })

            it('給了而非非空原始字串者(空字串、數字、布林、陣列、物件、包裝字串、符號)以固定訊息reject, 不轉字串、不送出任何指令', async function() {
                let { srv, ftp } = await connected('bad')
                let k = 0
                let obj = {
                    toString: () => {
                        k++
                        return 'sub'
                    },
                }
                // eslint-disable-next-line no-new-wrappers
                let vs = ['', 2024, 0, true, false, ['sub'], {}, obj, new String('sub'), Symbol('s')]
                let n = mark(tr, srv)
                let rs = []
                for (let v of vs) {
                    let r = await settleWithin(Promise.resolve().then(() => ftp.ls(v)), 6000)
                    rs.push(r.settled && !r.ok ? String(r.err) : (r.settled ? 'resolve' : 'pending'))
                }
                assert.strict.deepEqual(rs, vs.map(() => msg))
                assert.strict.deepEqual(k, 0)
                assert.strict.deepEqual(sent(tr, srv, n), [])
            })

        })

    })

})
