import fs from 'fs'
import assert from 'assert'
import { scanSinks, scanPublicOps } from './lib/scanRemoteSinks.mjs'


//盤點型守門(規則R-ARG-05): 公開操作之遠端字串參數皆於送出前經chkRemoteArg, 把字串送往伺服器之站點以各檔數釘住;
//  新增公開操作、新增參數、拿掉或移位檢查、新增送出站點皆使本檔失敗。新增者須先確認其字串經檢查, 再同步改本表與規則帳本之盤點
describe('unit-remote-arg-entries', function() {

    let read = (f) => fs.readFileSync(`./src/${f}`, 'utf8')

    //ops, 各協定之公開操作表: params為參數名全集; checks為頂層檢查[參數(或建構設定之變數), 操作名, 訊息中之名稱, FTP之檢查函數(省略為ftpPath)]; delegate為委派之函數與參數;
    //  assign為須沿用檢查回傳值者(該值會經字串串接送出, 檢查之值即送出之值)
    //  FTP之遠端路徑以ftpPath(控制字元與首尾空白)、會建立資料夾者以ftpPathDirs(另含資料夾段結尾空白)檢查, 帳號密碼只以ftp檢查控制字元; SFTP一律sftp
    //  必填之遠端路徑(無預設值者: syncToLocal、syncToRemote之fdRemote, cwd、stat、mkdir之fpRemote; isFile、isFolder委派stat)改用*Req版本(非空原始字串, 兩協定一致, 規則R-ARG-07; mkdir自第951項續輪起): FTP為ftpPathReq、ftpPathDirsReq, SFTP為sftpReq
    let ops = (m) => ({
        conn: { params: ['optCall'], checks: m === 'ftp' ? [['username', 'ftpConn', 'opt.username', 'ftp'], ['password', 'ftpConn', 'opt.password', 'ftp']] : [] },
        quit: { params: ['optCall'], checks: [] },
        ls: { params: ['fdRemote', 'optCall'], checks: [['fdRemote', 'ftpLs', 'fdRemote', m === 'ftp' ? 'ftpPathOpt' : 'sftpOpt']], assign: true },
        isFile: { params: ['fpRemote', 'optCall'], checks: [], delegate: ['ftpStateTar', 'fpRemote'] },
        isFolder: { params: ['fpRemote', 'optCall'], checks: [], delegate: ['ftpStateTar', 'fpRemote'] },
        download: { params: ['fpRemote', 'fpLocal', 'cbProcess', 'optCall'], checks: [['fpRemote', 'ftpDownload', 'fpRemote']] },
        upload: { params: ['fpLocal', 'fpRemote', 'cbProcess', 'optCall'], checks: [['fpRemote', 'ftpUpload', 'fpRemote', m === 'ftp' ? 'ftpPathDirs' : undefined]] },
        syncToLocal: { params: ['fdRemote', 'fdLocal', 'cbProcess', 'opt'], checks: [['fdRemote', 'ftpSyncToLocal', 'fdRemote', m === 'ftp' ? 'ftpPathReq' : 'sftpReq']], assign: m === 'ftp' },
        syncToRemote: { params: ['fdLocal', 'fdRemote', 'cbProcess', 'opt'], checks: [['fdRemote', 'ftpSyncToRemote', 'fdRemote', m === 'ftp' ? 'ftpPathDirsReq' : 'sftpReq']], assign: m === 'ftp' },
        stat: { params: ['fpRemote', 'optCall'], checks: [['fpRemote', 'ftpStat', 'fpRemote', m === 'ftp' ? 'ftpPathReq' : 'sftpReq']], assign: m === 'ftp' },
        mkdir: { params: ['fpRemote', 'optCall'], checks: [['fpRemote', 'ftpMkdir', 'fpRemote', m === 'ftp' ? 'ftpPathDirsReq' : 'sftpReq']] },
        cwd: { params: ['fpRemote', 'optCall'], checks: [['fpRemote', 'ftpCwd', 'fpRemote', m === 'ftp' ? 'ftpPathReq' : 'sftpReq']], assign: m === 'ftp' },
        pwd: { params: ['optCall'], checks: [] },
    })

    //pinned, '<鍵>=<次數>'以空白分隔之清單轉為物件
    let pinned = (text) => Object.fromEntries(text.split(/\s+/).filter((v) => v !== '').map((v) => {
        let [k, n] = v.split('=')
        return [k, Number(n)]
    }))

    //sites, 各src檔之送出站點(連線物件上之方法呼叫、中介函數呼叫、函式庫建立、連線物件之別名與傳出); 未列之檔應為無站點
    let sites = {
        //  alias:<pattern>、pass:guardList、pass:list.call與pass:get之一處為列舉之最終回應判定(guardList): 只包裝jsftp之list、getPasvSocket、execute, 路徑仍為ftpLs入口檢查過者, 不新增送出之指令
        //  login之getFeatures與auth送出jsftp原於首個指令前所送之登入指令(FEAT、SYST、USER、PASS、TYPE I), 帳號與密碼於ftpConn檢查過
        //  ask為查詢遠端路徑種類之指令(MLST、SIZE、CWD、PWD、MKD), list為列舉: 路徑皆為入口檢查過者或其上層; CWD另含切回原工作資料夾一處, 其值取自PWD之回覆並經pwdOf檢查
        'CoreFTP.mjs': pinned(`
            alias:<pattern>=1 alias:client=1 alias:execute=1 alias:ps=1 alias:s=2 alias:sock=1
            call:auth=1 call:get=1 call:getFeatures=1 call:getPutSocket=1 call:list=1 call:raw=4 call:rename=1
            new:Jsftp=1
            pass:client.auth=2 pass:cmdOn=2 pass:connKeeper.genLink=1 pass:get=4 pass:guardList=1 pass:list.call=1 pass:listRaw=2 pass:login=1 pass:send=1 pass:sendOn=3 pass:size=2 pass:watchClose=2
            wrap:ask=6 wrap:cmd=5 wrap:cmdOn=2 wrap:list=4 wrap:listRaw=2 wrap:lsNow=2 wrap:putStream=1 wrap:rawOn=5 wrap:reqLink=1 wrap:reqOn=2 wrap:sendOn=3 wrap:statOn=2
        `),
        //  SFTP之stat與reqLink各含一處為重新連線後確認工作資料夾(replay): 送出者為ftpCwd成功時伺服器回報之絕對路徑(輸入已於ftpCwd入口檢查), 非使用者原始值
        //  readdir為自行列舉(sftpList), fmtError只組成錯誤而不送出; hasFolder只以stat查資料夾, 路徑為入口檢查過者之各層資料夾
        //  lstat一處為syncToRemote確認目標資料夾不存在(isMissing), 路徑為其入口檢查過者
        //  sftp.open兩處為sftpPutFile(上傳之暫存名)與sftpGetFile(下載, 路徑為ftpDownload入口檢查過者); fstat、read、close與write只帶伺服器所給之檔案代號
        'CoreSFTP.mjs': pinned(`
            alias:sftp=4
            call:close=6 call:connect=1 call:delete=1 call:fmtError=1 call:fstat=1 call:lstat=1 call:mkdir=1 call:open=2 call:posixRename=1
            call:read=1 call:readdir=1 call:realPath=3 call:rename=1 call:stat=5 call:write=1
            new:SFTPClient=1
            pass:connKeeper.genLink=1 pass:get=3 pass:hasFolder=2 pass:sftpConnect=1 pass:sftpList=1 pass:sftpMkdirp=2 pass:sftpPutFile=1
            wrap:req=5 wrap:reqLink=3 wrap:sftpGetFile=1 wrap:sftpList=1 wrap:sftpMkdirp=2 wrap:sftpPutFile=1 wrap:statOn=2 wrap:statRaw=2
        `),
        'connKeeper.mjs': pinned('pass:destroyRaw=1 pass:run=1'),
    }

    //violations, 公開操作盤點與期望表之差異(空陣列即一致)
    let violations = (actual, expected, method) => {
        let rs = []
        let a = Object.keys(actual).sort()
        let e = Object.keys(expected).sort()
        if (JSON.stringify(a) !== JSON.stringify(e)) {
            rs.push(`operations differ: actual [${a}] expected [${e}]`)
        }
        for (let name of e) {
            let ac = actual[name]
            let ex = expected[name]
            if (!ac) {
                continue
            }
            if (JSON.stringify(ac.params) !== JSON.stringify(ex.params)) {
                rs.push(`${name}: params differ [${ac.params}]`)
            }
            let got = ac.checks.map((c) => `${c.method}|${c.arg}|${c.op}|${c.name}|${c.first ? 'first' : 'late'}`)
            let want = ex.checks.map(([arg, op, n, fn]) => `${method === 'ftp' ? (fn || 'ftpPath') : (fn || method)}|${arg}|${op}|${n}|first`)
            if (JSON.stringify(got) !== JSON.stringify(want)) {
                rs.push(`${name}: checks differ actual [${got}] expected [${want}]`)
            }
            if (ex.assign && !ac.checks.every((c) => c.assigned)) {
                rs.push(`${name}: the checked value is not the value used`)
            }
            if (ac.rewritten.length > 0) {
                rs.push(`${name}: rewritten after the check [${ac.rewritten}]`)
            }
            if (ex.delegate && !ac.delegates.some((d) => d.callee === ex.delegate[0] && d.arg === ex.delegate[1])) {
                rs.push(`${name}: does not delegate ${ex.delegate[1]} to ${ex.delegate[0]}`)
            }
        }
        return rs
    }

    describe('公開操作', function() {

        it('FTP: 公開操作、參數與檢查(頂層、先於重新連線、建立本機資料夾與送出)與盤點表一致', function() {
            assert.strict.deepEqual(violations(scanPublicOps(read('CoreFTP.mjs'), 'CoreFTP'), ops('ftp'), 'ftp'), [])
        })

        it('SFTP: 公開操作、參數與檢查與盤點表一致(conn之帳號密碼不經控制連線, 不檢)', function() {
            assert.strict.deepEqual(violations(scanPublicOps(read('CoreSFTP.mjs'), 'CoreSFTP'), ops('sftp'), 'sftp'), [])
        })

        it('兩協定皆自chkRemoteArg匯入單一檢查函數', function() {
            for (let f of ['CoreFTP.mjs', 'CoreSFTP.mjs']) {
                assert.ok(read(f).includes(`import chkRemoteArg from './chkRemoteArg.mjs'`), `${f} must import chkRemoteArg`)
            }
        })

    })

    describe('送出站點', function() {

        it('各src檔之送出站點數與盤點表一致', function() {
            let files = fs.readdirSync('./src', { recursive: true }).map((f) => String(f).replace(/\\/g, '/')).filter((f) => /\.(mjs|js|cjs)$/.test(f))
            assert.ok(files.length >= 10, 'must scan the source files')
            let actual = {}
            for (let f of files) {
                let r = scanSinks(read(f))
                if (Object.keys(r).length > 0) {
                    actual[f] = r
                }
            }
            assert.strict.deepEqual(actual, sites)
        })

        it('掃描器對已知正例有結果(FTP與SFTP之直接送出)', function() {
            assert.ok(scanSinks(read('CoreFTP.mjs'))['call:raw'] >= 1, 'raw must be found')
            assert.ok(scanSinks(read('CoreSFTP.mjs'))['call:readdir'] >= 1, 'readdir must be found')
        })

    })

    describe('掃描器盲點自測(夾具原始碼)', function() {

        let head = `import Jsftp from 'jsftp'\n`

        it('別名、解構、括號存取、動態成員、可選呼叫、傳出引數、深層成員與函式庫建立皆被抓到', function() {
            let code = `${head}
                function f(link, p, m) {
                    let c = link.client
                    let { raw } = link.client
                    link.client['raw'](p)
                    link.client[m](p)
                    link.client?.raw(p)
                    foo(link.client)
                    conn.socket.write(p)
                    let j = new Jsftp({})
                    let k = Jsftp({})
                }
            `
            assert.strict.deepEqual(scanSinks(code), {
                'alias:<pattern>': 1,
                'alias:c': 1,
                'call:<computed>': 1,
                'call:raw': 2,
                'call:write': 1,
                'new:Jsftp': 2,
                'pass:foo': 1,
            })
        })

        it('改名解構、條件與邏輯運算之別名、指派至成員、回調參數之呼叫與動態匯入皆被抓到', function() {
            let code = `
                async function f(link, ok, p) {
                    let { client: c1 } = link
                    let c2 = ok ? link.client : null
                    let c3 = link.client || null
                    this.c4 = link.client
                    await req(link, (c) => c.delete(p), 'op')
                    await connKeeper.reqLink(link, (d) => d.rmdir(p), {})
                    await import('jsftp')
                }
            `
            assert.strict.deepEqual(scanSinks(code), {
                'alias:<pattern>': 2,
                'alias:c2': 1,
                'alias:c3': 1,
                'call:delete': 1,
                'call:rmdir': 1,
                'import:jsftp': 1,
                'wrap:req': 1,
                'wrap:reqLink': 1,
            })
        })

        it('非連線物件之同名呼叫與不送資料之方法不列入', function() {
            let code = `
                function f(opt, kp, k) {
                    get(opt, 'a')
                    kp.get(k)
                    link.client.on('error', k)
                    link.client.destroy()
                    chkRemoteArg.sftp(k, 'op', 'p')
                }
            `
            assert.strict.deepEqual(scanSinks(code), {})
        })

        //fixture, 工廠函數夾具: body為ftpRm之本體
        let fixture = (body, extra = '') => `
            function Core() {
                async function ftpRm(fpRemote, optCall = {}) {
                    ${body}
                }
                return {
                    rm: ftpRm,
                    ${extra}
                }
            }
        `
        let expected = { rm: { params: ['fpRemote', 'optCall'], checks: [['fpRemote', 'ftpRm', 'fpRemote', 'ftp']], assign: true } }
        let good = `fpRemote = chkRemoteArg.ftp(fpRemote, 'ftpRm', 'fpRemote')\n await keeper.acquire('ftpRm')`

        it('應用ftpPath之路徑只用ftp檢查(缺首尾空白檢查)、應用ftpPathDirs而只用ftpPath: 被判為違反', function() {
            let ex = (fn) => ({ rm: { params: ['fpRemote', 'optCall'], checks: [['fpRemote', 'ftpRm', 'fpRemote', fn]] } })
            let code = (fn) => fixture(`chkRemoteArg.${fn}(fpRemote, 'ftpRm', 'fpRemote')\n await keeper.acquire('ftpRm')`)
            assert.ok(violations(scanPublicOps(code('ftp'), 'Core'), ex(undefined), 'ftp').length > 0, 'ftp instead of ftpPath')
            assert.ok(violations(scanPublicOps(code('ftpPath'), 'Core'), ex('ftpPathDirs'), 'ftp').length > 0, 'ftpPath instead of ftpPathDirs')
            assert.strict.deepEqual(violations(scanPublicOps(code('ftpPath'), 'Core'), ex(undefined), 'ftp'), [])
        })

        it('應用必填版本(ftpPathReq、ftpPathDirsReq、sftpReq)之路徑只用不含必填檢查之版本: 被判為違反(規則R-ARG-07)', function() {
            let ex = (fn) => ({ rm: { params: ['fpRemote', 'optCall'], checks: [['fpRemote', 'ftpRm', 'fpRemote', fn]] } })
            let code = (fn) => fixture(`chkRemoteArg.${fn}(fpRemote, 'ftpRm', 'fpRemote')\n await keeper.acquire('ftpRm')`)
            //FTP: ftpPath(缺必填)不得取代ftpPathReq, ftpPathDirs不得取代ftpPathDirsReq
            assert.ok(violations(scanPublicOps(code('ftpPath'), 'Core'), ex('ftpPathReq'), 'ftp').length > 0, 'ftpPath instead of ftpPathReq')
            assert.ok(violations(scanPublicOps(code('ftpPathDirs'), 'Core'), ex('ftpPathDirsReq'), 'ftp').length > 0, 'ftpPathDirs instead of ftpPathDirsReq')
            assert.ok(violations(scanPublicOps(code('ftpPathReq'), 'Core'), ex('ftpPathDirsReq'), 'ftp').length > 0, 'ftpPathReq instead of ftpPathDirsReq')
            assert.strict.deepEqual(violations(scanPublicOps(code('ftpPathReq'), 'Core'), ex('ftpPathReq'), 'ftp'), [])
            assert.strict.deepEqual(violations(scanPublicOps(code('ftpPathDirsReq'), 'Core'), ex('ftpPathDirsReq'), 'ftp'), [])
            //SFTP: sftp(缺必填)不得取代sftpReq
            assert.ok(violations(scanPublicOps(code('sftp'), 'Core'), ex('sftpReq'), 'sftp').length > 0, 'sftp instead of sftpReq')
            assert.strict.deepEqual(violations(scanPublicOps(code('sftpReq'), 'Core'), ex('sftpReq'), 'sftp'), [])
            assert.strict.deepEqual(violations(scanPublicOps(code('sftp'), 'Core'), ex(undefined), 'sftp'), [])
        })

        it('正例: 頂層且先於送出之檢查通過', function() {
            assert.strict.deepEqual(violations(scanPublicOps(fixture(good), 'Core'), expected, 'ftp'), [])
        })

        it('正例: catch以throw結束之try區塊內之檢查視為頂層', function() {
            let code = fixture(`try { fpRemote = chkRemoteArg.ftp(fpRemote, 'ftpRm', 'fpRemote') }\n catch (e) { keeper.refuse()\n throw e }\n await keeper.acquire('ftpRm')`)
            assert.strict.deepEqual(violations(scanPublicOps(code, 'Core'), expected, 'ftp'), [])
        })

        let bads = [
            ['新增公開操作而未列於盤點', fixture(good, 'chmod: async (fp) => rawOn(link, \'site\', fp),')],
            ['未檢查', fixture(`await keeper.acquire('ftpRm')`)],
            ['檢查置於條件內', fixture(`if (fpRemote) { chkRemoteArg.ftp(fpRemote, 'ftpRm', 'fpRemote') }\n await keeper.acquire('ftpRm')`)],
            ['檢查位於await之後', fixture(`await keeper.acquire('ftpRm')\n chkRemoteArg.ftp(fpRemote, 'ftpRm', 'fpRemote')`)],
            ['檢查位於建立本機資料夾之後', fixture(`fsCreateFolder(x)\n chkRemoteArg.ftp(fpRemote, 'ftpRm', 'fpRemote')`)],
            ['檢查了別的值', fixture(`chkRemoteArg.ftp(other, 'ftpRm', 'fpRemote')\n await keeper.acquire('ftpRm')`)],
            ['以SFTP規則檢查FTP路徑', fixture(`chkRemoteArg.sftp(fpRemote, 'ftpRm', 'fpRemote')\n await keeper.acquire('ftpRm')`)],
            ['操作名誤植', fixture(`chkRemoteArg.ftp(fpRemote, 'ftpLs', 'fpRemote')\n await keeper.acquire('ftpRm')`)],
            ['try之catch吞掉拋錯', fixture(`try { fpRemote = chkRemoteArg.ftp(fpRemote, 'ftpRm', 'fpRemote') }\n catch (e) {}\n await keeper.acquire('ftpRm')`)],
            ['未沿用檢查回傳值', fixture(`chkRemoteArg.ftp(fpRemote, 'ftpRm', 'fpRemote')\n await keeper.acquire('ftpRm')`)],
            ['檢查後改寫參數', fixture(`${good}\n fpRemote = decodeURIComponent(fpRemote)`)],
            ['檢查位於直接送出之後', fixture(`link.client.raw('dele', x)\n ${good}`)],
            ['檢查位於本機寫入之後', fixture(`fs.mkdirSync(x)\n ${good}`)],
            ['檢查位於重新連線之後', fixture(`keeper.reconnect(link)\n ${good}`)],
        ]

        bads.forEach(([label, code]) => {
            it(`${label}: 被判為違反`, function() {
                assert.ok(violations(scanPublicOps(code, 'Core'), expected, 'ftp').length > 0, 'violation must be reported')
            })
        })

    })

})
