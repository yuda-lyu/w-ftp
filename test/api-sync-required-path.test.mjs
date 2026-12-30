import fs from 'fs'
import assert from 'assert'
import w from 'wsemi'
import { prepareDirs, put, tree, harness, rejected, resolved, sentSince } from './lib/connTestKit.mjs'


//必填遠端路徑之入口檢查(規則R-ARG-07, 排程第951項之中1/FT1與FT2; FTP與SFTP, 真實WFtp經假伺服器)
//規格: 必填之遠端路徑(syncToLocal、syncToRemote之fdRemote, cwd、stat、isFile、isFolder之fpRemote)須為非空字串;
//  未給或給了而無效者於送出任何指令、建立本機資料夾與任何傳輸之前以固定訊息reject, 訊息不回顯傳入值.
//  改前缺陷: syncToRemote漏給fdRemote時, 本機檔全部上傳至遠端目前資料夾(覆蓋同名檔)且回成功; FTP之stat/isFolder無參數時送出無參數MLST而回目前資料夾之資訊
describe('api-sync-required-path', function() {

    let fdBase = './test/_tmp/sync-required-path'
    let h = null

    before(function() {
        w.fsDeleteFolder(fdBase)
    })

    beforeEach(function() {
        h = harness()
    })

    afterEach(async function() {
        await h.cleanup()
    })

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    //badsOf, 必填路徑之無效值(含未給); 每個值皆須被拒
    //  兩協定一致(規則R-ARG-07, 排程第951項續輪): 須為非空之原始字串(dspec S1), 數字、布林、物件、陣列、包裝字串、具toString之物件一律拒收且不轉字串
    //  (第951項前輪FTP仍依R-ARG-01轉字串放行, 續輪收嚴)
    let badsOf = () => [
        ['undefined', undefined],
        ['null', null],
        ['空字串', ''],
        ['數字', 5],
        ['數字0', 0],
        ['布林', true],
        ['物件', {}],
        ['非空陣列', ['a']],
        ['空陣列', []],
        ['具toString之物件', { toString: () => 'a' }],
        ['toString回空字串之物件', { toString: () => '' }],
        ['包裝字串', new String('a')], // eslint-disable-line no-new-wrappers
    ]

    //start, 建立本案例之伺服器與已登入之實例(遠端根目錄有同名舊檔、無子資料夾)
    let start = async (proto, name) => {
        let c = prepareDirs(fdBase, `${proto}-${name}`)
        put(c.fdSrv, 'a.txt', 'REMOTE-A')
        put(c.fdLocal, 'a.txt', 'local-a')
        put(c.fdLocal, 'sub/b.txt', 'local-b-22')
        let srv = proto === 'FTP' ? await h.ftpServer({ fdRoot: c.fdSrv }) : await h.sftpServer({ fdRoot: c.fdSrv })
        let ftp = h.client(proto, srv.port, { timeLimit: 5000, fdDownloadTemp: c.fdTemp })
        await resolved(ftp.conn(), 'conn')
        await resolved(ftp.pwd(), 'pwd') //登入完成後才取快照
        let n0 = proto === 'FTP' ? srv.cmds.length : srv.reqs.length
        //boundary, 同一控制連線上之pwd往返, 此前送出者此時必已到達伺服器
        let boundary = async () => {
            await resolved(ftp.pwd(), 'pwd boundary')
            return sentSince(proto, srv, n0)
        }
        return { c, srv, ftp, boundary }
    }

    for (let proto of ['FTP', 'SFTP']) {

        describe(proto, function() {

            it('syncToRemote: fdRemote未給或無效即以固定訊息reject, 不送出任何指令, 遠端目前資料夾之同名檔與整棵樹不變(改前: 本機檔全部上傳至遠端目前資料夾並回成功)', async function() {
                let { c, ftp, boundary } = await start(proto, 'sr')
                let before = tree(c.fdSrv)
                //規格: 未給fdRemote即reject(固定訊息, 先於任何連線操作與傳輸)
                let e0 = await rejected(ftp.syncToRemote(c.fdLocal), 'syncToRemote(省略fdRemote)')
                assert.strict.deepEqual(e0, 'ftpSyncToRemote: invalid fdRemote: must be a non-empty string')
                for (let [label, v] of badsOf(proto)) {
                    let e = await rejected(ftp.syncToRemote(c.fdLocal, v), `syncToRemote(${label})`)
                    assert.strict.deepEqual(e, 'ftpSyncToRemote: invalid fdRemote: must be a non-empty string', label)
                }
                assert.strict.deepEqual(await boundary(), [], '被拒時不得向伺服器送出任何東西')
                assert.strict.deepEqual(tree(c.fdSrv), before, '遠端樹不得改變(未上傳sub/b.txt)')
                assert.strict.deepEqual(fs.readFileSync(`${c.fdSrv}/a.txt`, 'utf8'), 'REMOTE-A', '遠端目前資料夾之同名檔不得被覆蓋')
            })

            it('syncToRemote: 合法之fdRemote(\'.\'、既有之子資料夾)照舊同步(護欄案, 改前改後皆通過)', async function() {
                let { c, ftp } = await start(proto, 'sr-ok')
                put(c.fdSrv, 'dst/keep.txt', 'k')
                let r = await resolved(ftp.syncToRemote(c.fdLocal, './dst'), 'syncToRemote(./dst)')
                assert.strict.deepEqual(r.num, 2)
                assert.strict.deepEqual(fs.readFileSync(`${c.fdSrv}/dst/a.txt`, 'utf8'), 'local-a')
                assert.strict.deepEqual(fs.readFileSync(`${c.fdSrv}/dst/sub/b.txt`, 'utf8'), 'local-b-22')
                assert.strict.deepEqual(fs.readFileSync(`${c.fdSrv}/a.txt`, 'utf8'), 'REMOTE-A', '目標子資料夾以外不受影響')
                let r2 = await resolved(ftp.syncToRemote(c.fdLocal, '.'), 'syncToRemote(.)')
                assert.strict.deepEqual(r2.num, 2) //'.'為目前資料夾, a.txt大小不同與sub/b.txt不存在
                assert.strict.deepEqual(fs.readFileSync(`${c.fdSrv}/a.txt`, 'utf8'), 'local-a')
            })

            it('syncToLocal: fdRemote未給或無效即以固定訊息reject, 先於建立本機資料夾與送出任何指令', async function() {
                let { c, ftp, boundary } = await start(proto, 'sl')
                let fdNew = `${c.fd}/dl-new`
                let e0 = await rejected(ftp.syncToLocal(undefined, fdNew), 'syncToLocal(未給)')
                assert.strict.deepEqual(e0, 'ftpSyncToLocal: invalid fdRemote: must be a non-empty string')
                for (let [label, v] of badsOf(proto)) {
                    let e = await rejected(ftp.syncToLocal(v, fdNew), `syncToLocal(${label})`)
                    assert.strict.deepEqual(e, 'ftpSyncToLocal: invalid fdRemote: must be a non-empty string', label)
                }
                assert.strict.deepEqual(await boundary(), [], '被拒時不得向伺服器送出任何東西')
                assert.strict.deepEqual(fs.existsSync(fdNew), false, '被拒時不得建立本機資料夾')
            })

            it('syncToLocal: 合法之fdRemote(\'.\')照舊同步(護欄案, 改前改後皆通過)', async function() {
                let { c, ftp } = await start(proto, 'sl-ok')
                let fdNew = `${c.fd}/dl-ok`
                let r = await resolved(ftp.syncToLocal('.', fdNew), 'syncToLocal(.)')
                assert.strict.deepEqual(r.num, 1)
                assert.strict.deepEqual(fs.readFileSync(`${fdNew}/a.txt`, 'utf8'), 'REMOTE-A')
            })

            //cwd、stat、isFile、isFolder: 必填之fpRemote; 操作名分別為ftpCwd與ftpStat(三者共用)
            for (let [op, name] of [['cwd', 'ftpCwd'], ['stat', 'ftpStat'], ['isFile', 'ftpStat'], ['isFolder', 'ftpStat']]) {

                it(`${op}: fpRemote未給或無效即以固定訊息reject, 不送出任何指令(改前: FTP送出無參數之MLST而回目前資料夾之資訊, SFTP之stat回err物件而非reject, SFTP之cwd已拒但訊息格式不同)`, async function() {
                    let { ftp, boundary } = await start(proto, `op-${op}`)
                    let msg = `${name}: invalid fpRemote: must be a non-empty string`
                    let e0 = await rejected(ftp[op](), `${op}(省略)`)
                    assert.strict.deepEqual(e0, msg)
                    for (let [label, v] of badsOf(proto)) {
                        let e = await rejected(ftp[op](v), `${op}(${label})`)
                        assert.strict.deepEqual(e, msg, label)
                    }
                    assert.strict.deepEqual(await boundary(), [], '被拒時不得向伺服器送出任何東西')
                })

            }

            it('cwd被拒者不列入重新連線之重放(FTP: 伺服器關閉控制連線後重放只含成功之cwd; SFTP: 工作資料夾不受被拒者影響)', async function() {
                let { c, srv, ftp } = await start(proto, 'cwd-replay')
                put(c.fdSrv, 'dst/x.txt', 'x')
                for (let [label, v] of badsOf(proto)) {
                    await rejected(ftp.cwd(v), `cwd(${label})`)
                }
                await resolved(ftp.cwd('dst'), 'cwd(dst)')
                if (proto === 'FTP') {
                    //伺服器關閉控制連線, 下一個操作重新連線並依序重放成功之cwd; 被拒者若曾被記錄, 重放清單會多出無參數之cwd
                    await resolved(srv.dropControls(), 'drop')
                    assert.strict.deepEqual(await resolved(ftp.isFile('x.txt'), 'isFile'), true)
                    assert.strict.deepEqual(srv.cmds.filter((v) => /^cwd/i.test(v)), ['cwd dst', 'cwd /dst'], '被拒之cwd不得送出, 重放只含成功者')
                }
                else {
                    assert.strict.deepEqual(await resolved(ftp.isFile('x.txt'), 'isFile'), true)
                    assert.strict.deepEqual(String(await resolved(ftp.pwd(), 'pwd')).endsWith('/dst'), true)
                }
            })

            it('mkdir: fpRemote未給或無效即以固定訊息reject, 不送出任何指令, 不建立任何資料夾(改前: 未給與非字串回ok而不做事, FTP之數字與陣列轉字串後照做)', async function() {
                let { c, ftp, boundary } = await start(proto, 'mkdir')
                let before = tree(c.fdSrv)
                let msg = 'ftpMkdir: invalid fpRemote: must be a non-empty string'
                assert.strict.deepEqual(await rejected(ftp.mkdir(), 'mkdir(省略)'), msg)
                for (let [label, v] of badsOf(proto)) {
                    assert.strict.deepEqual(await rejected(ftp.mkdir(v), `mkdir(${label})`), msg, label)
                }
                assert.strict.deepEqual(await boundary(), [], '被拒時不得向伺服器送出任何東西')
                assert.strict.deepEqual(tree(c.fdSrv), before, '不得建立任何資料夾')
            })

            it('mkdir: 合法之檔案路徑照舊(建其父資料夾; 單層檔名不建任何資料夾; 護欄案, 改前改後皆通過)', async function() {
                let { c, ftp } = await start(proto, 'mkdir-ok')
                await resolved(ftp.mkdir('m1/m2/f.txt'), 'mkdir(多層)')
                assert.strict.deepEqual(tree(c.fdSrv), ['a.txt', 'm1/', 'm1/m2/'])
                await resolved(ftp.mkdir('single.txt'), 'mkdir(單層檔名)')
                assert.strict.deepEqual(tree(c.fdSrv), ['a.txt', 'm1/', 'm1/m2/'])
            })

            it('非字串值不被轉字串: 六個必填入口加mkdir收到具toString之物件時, toString與Symbol.toPrimitive之呼叫皆為0次(檢查之值即使用之值, 不轉換)', async function() {
                let { c, ftp } = await start(proto, 'no-convert')
                let n = 0
                let mk = () => ({
                    toString: () => {
                        n++
                        return 'a'
                    },
                    [Symbol.toPrimitive]: () => {
                        n++
                        return 'a'
                    },
                })
                for (let call of [
                    () => ftp.cwd(mk()),
                    () => ftp.stat(mk()),
                    () => ftp.isFile(mk()),
                    () => ftp.isFolder(mk()),
                    () => ftp.mkdir(mk()),
                    () => ftp.syncToLocal(mk(), `${c.fd}/dl-nc`),
                    () => ftp.syncToRemote(c.fdLocal, mk()),
                ]) {
                    await rejected(call(), 'call')
                }
                assert.strict.deepEqual(n, 0)
            })

            it('stat、isFile、isFolder: 合法之路徑照舊(護欄案, 改前改後皆通過)', async function() {
                let { ftp } = await start(proto, 'op-ok')
                assert.strict.deepEqual(await resolved(ftp.isFile('a.txt'), 'isFile'), true)
                assert.strict.deepEqual(await resolved(ftp.isFolder('.'), 'isFolder(.)'), true)
                assert.strict.deepEqual(await resolved(ftp.isFolder('a.txt'), 'isFolder(file)'), false)
                let st = await resolved(ftp.stat('a.txt'), 'stat')
                assert.strict.deepEqual(st.size, 8)
            })

        })

    }

})
