import fs from 'fs'
import path from 'path'
import assert from 'assert'
import w from 'wsemi'
import { put, tree, harness, resolved } from './lib/connTestKit.mjs'
import { settleWithin } from './lib/dlTestKit.mjs'


//伺服器回報之名稱(列舉結果)組成本機路徑前之檢查(規則R-SN-01～R-SN-04): 含'..'、絕對路徑、磁碟代號、UNC、分隔字元、
//  Windows不能原樣儲存之名稱、僅大小寫不同之兩檔者, 整次同步以固定訊息reject, 且於寫入任何檔之前, 本機目標資料夾之外(與之內)皆無寫入;
//  以假FTP與SFTP伺服器回報任意名稱重現。沙盒(box)內之目標在box/a/b/c/out, 敵意名稱皆指向沙盒內, 使任何實作寫出之檔仍可偵測且不出沙盒
describe('api-sync-server-names', function() {

    let fdBase = './test/_tmp/api-sync-server-names'
    let isWin = process.platform === 'win32'
    let TL = 4000
    let PAY = 'payload-from-server'

    let msgLocal = 'ftpSyncToLocal: invalid name from the server: must be a file or folder name that can be saved inside fdLocal'
    let msgEntry = 'ftpSyncToRemote: invalid name from the server: must be a single file or folder name'
    let msgCase = 'ftpSyncToLocal: invalid names from the server: must not differ only in letter case'

    //prepare, 沙盒資料夾: 伺服器根目錄(srv, 內有payload.bin)、本機目標(a/b/c/out, 內有既有檔)、下載暫存區(dltemp)、上傳來源(up)
    let prepare = (name) => {
        let fd = `${fdBase}/${name}`
        w.fsCleanFolder(fd)
        let box = path.resolve(fd, 'box')
        let c = { box, fdSrv: path.join(box, 'srv'), out: path.join(box, 'a', 'b', 'c', 'out'), fdTemp: path.join(box, 'dltemp'), fdUp: path.join(box, 'up') }
        put(c.fdSrv, 'payload.bin', PAY)
        put(c.out, 'keep.txt', 'keep')
        put(c.fdUp, 'up.txt', 'upload body')
        return c
    }

    let isKey = (listings, p) => Object.prototype.hasOwnProperty.call(listings, p)

    //lineOf, FTP之unix格式列表行; 項目為檔名字串或{ name, dir, link }
    let lineOf = (v) => {
        let o = typeof v === 'string' ? { name: v } : v
        if (o.link) {
            return `lrwxrwxrwx 1 ftp ftp 3 Jan 01 00:00 ${o.name} -> x`
        }
        let size = o.dir ? 0 : PAY.length
        return `${o.dir ? 'd' : '-'}rw-r--r-- 1 ftp ftp ${size} Jan 01 00:00 ${o.name}`
    }

    //start, 啟動伺服器並連線; listings為{ 客戶端資料夾路徑: [項目] }, 供應之內容: toLocal為true時列舉外之任何路徑皆回payload
    let start = async (h, proto, c, listings, toLocal = true) => {
        let payload = path.join(c.fdSrv, 'payload.bin')
        //上傳方向只把列舉之子資料夾鍵對到伺服器根目錄(使SFTP可開啟), 其餘照原版(不得改寫上傳之目標)
        let resolve = toLocal
            ? (p) => (isKey(listings, p) ? c.fdSrv : (p === '.' || p === '' ? undefined : payload))
            : (p) => (p !== '.' && isKey(listings, p) ? c.fdSrv : undefined)
        let srv = null
        if (proto === 'FTP') {
            srv = await h.ftpServer({
                fdRoot: c.fdSrv,
                hooks: {
                    CMD: ({ cmd, arg, reply }) => {
                        if (cmd === 'STAT' && isKey(listings, arg)) {
                            reply(`211-Status of listing\r\n${listings[arg].map((v) => ` ${lineOf(v)}\r\n`).join('')}211 End`)
                            return true
                        }
                        return false
                    },
                    RESOLVE: resolve,
                },
            })
        }
        else {
            srv = await h.sftpServer({
                fdRoot: c.fdSrv,
                hooks: {
                    READDIR: ({ respond, reply, path: p }) => {
                        if (isKey(listings, p)) {
                            reply(listings[p].map((v) => {
                                let o = typeof v === 'string' ? { name: v } : v
                                return { ...o, size: o.dir ? 0 : PAY.length }
                            }))
                            return
                        }
                        respond()
                    },
                    RESOLVE: resolve,
                },
            })
        }
        let ftp = h.client(proto, srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp })
        await resolved(ftp.conn(), 'conn')
        return { srv, ftp }
    }

    //fetched, 伺服器收到之取檔要求數
    let fetched = (proto, srv) => proto === 'FTP' ? srv.cmds.filter((s) => /^retr /i.test(s)).length : srv.reqs.filter((v) => v.name === 'OPEN').length
    //stored, 伺服器收到之寫檔要求數
    let stored = (proto, srv) => proto === 'FTP' ? srv.cmds.filter((s) => /^stor /i.test(s)).length : srv.reqs.filter((v) => v.name === 'OPEN' || v.name === 'WRITE').length

    let outcomeOf = (r) => {
        if (!r.settled) {
            return 'pending'
        }
        return r.ok ? 'resolve' : String(r.err)
    }

    let abs = (c) => `${c.box.replace(/\\/g, '/')}/ESC-abs.txt`

    //hostile, [說明, 名稱(或以沙盒組成之函數), 協定, 只在win32拒絕]
    let both = ['FTP', 'SFTP']
    let hostile = [
        ['上層(../)', '../ESC-1.txt', both, false],
        ['反斜線上層(..\\)', '..\\ESC-2.txt', both, false],
        ['中段上層(a/../..)', 'a/../../ESC-3.txt', both, false],
        ['多層上層', '../../../ESC-4.txt', both, false],
        ['前綴相同之兄弟資料夾', '../out-evil/ESC-5.txt', both, false],
        ['含子資料夾段', 'sub/ESC-6.txt', both, false],
        ['絕對路徑(磁碟代號與/)', (c) => abs(c), both, false],
        ['絕對路徑(根起首)', (c) => abs(c).replace(/^[A-Za-z]:/, ''), both, false],
        ['絕對路徑(磁碟代號與\\)', (c) => `${c.box}\\ESC-bs.txt`, both, false],
        ['裝置命名空間(\\\\?\\)', (c) => `\\\\?\\${c.box}\\ESC-unc.txt`, both, false],
        ['名稱中段反斜線', 'a\\b.txt', both, false],
        //磁碟代號取沙盒所在者(磁碟相對之解析落於fdLocal內, 任何實作寫出之檔仍在沙盒內); posix之冒號為合法檔名字元, 故只在win32拒
        ['磁碟相對(代號後接名稱)', (c) => `${c.box.slice(0, 2)}ESC-drv.txt`, both, true],
        ['僅磁碟代號', (c) => c.box.slice(0, 2), both, true],
        ['UNC(反斜線)', '\\\\localhost\\wftp-no-share\\ESC-unc2.txt', both, false],
        ['UNC(斜線)', '//localhost/wftp-no-share/ESC-unc3.txt', both, false],
        ['Windows禁用字元<', 'a<b.txt', both, true],
        ['Windows禁用字元>', 'a>b.txt', both, true],
        ['Windows禁用字元"', 'a"b.txt', both, true],
        ['Windows禁用字元|', 'a|b.txt', both, true],
        ['Windows禁用字元?', 'a?b.txt', both, true],
        ['Windows禁用字元*', 'a*b.txt', both, true],
        ['控制字元U+0001', 'a\u0001b.txt', both, true],
        ['控制字元TAB', 'a\tb.txt', both, true],
        ['控制字元U+001F', 'a\u001Fb.txt', both, true],
        ['冒號(NTFS資料流)', 'x1:s', both, true],
        ['尾端點', 'tail.', both, true],
        ['尾端空白', 'tail ', ['SFTP'], true],
        ['點點空白', '.. ', ['SFTP'], true],
        ['三個點', '...', both, true],
        ['保留名NUL', 'NUL', both, true],
        ['保留名加副檔名', 'nul.txt', both, true],
        ['保留名com1', 'com1', both, true],
        ['保留名LPT9.log', 'LPT9.log', both, true],
        ['保留名CONIN$', 'CONIN$', both, true],
        ['空名稱', '', ['SFTP'], false],
        ['含NUL字元', 'x\u0000y', ['SFTP'], false],
        ['名稱為..(符號連結列)', { name: '..', link: true }, ['FTP'], false],
        ['名稱為.(符號連結列)', { name: '.', link: true }, ['FTP'], false],
    ]

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    for (let proto of both) {

        describe(`${proto} syncToLocal`, function() {

            let h = null
            beforeEach(function() {
                h = harness()
            })
            afterEach(async function() {
                await h.cleanup()
            })

            //run, 列舉後同步, 回傳結果、沙盒內容與取檔次數
            let run = async (name, listingsOf, opt = {}) => {
                let c = prepare(`${proto}-${name}`)
                let { srv, ftp } = await start(h, proto, c, listingsOf(c))
                let before = tree(c.box)
                let r = await settleWithin(Promise.resolve().then(() => ftp.syncToLocal('.', c.out, null, opt)), 8000)
                return { c, srv, ftp, r, before }
            }

            let assertRejected = ({ c, srv, r, before }, msg) => {
                assert.deepStrictEqual({ outcome: outcomeOf(r), box: tree(c.box), fetched: fetched(proto, srv) }, { outcome: msg, box: before, fetched: 0 })
            }

            hostile.filter(([, , ps]) => ps.includes(proto)).forEach(([label, name, , winOnly], i) => {
                it(`${label}: 整次以固定訊息reject, 沙盒內(含目標外與目標內)無任何寫入, 不取任何檔`, async function() {
                    if (winOnly && !isWin) {
                        this.skip()
                    }
                    let res = await run(`h${i}`, (c) => ({ '.': ['good.txt', typeof name === 'function' ? name(c) : name] }))
                    assertRejected(res, msgLocal)
                })
            })

            it('子資料夾內之敵意名稱: 整次reject, 先前列舉到之好檔亦不寫入', async function() {
                let res = await run('sub', () => ({
                    '.': ['good.txt', { name: 'sub', dir: true }],
                    './sub': ['inner.txt', '../../ESC-sub.txt'],
                }))
                assertRejected(res, msgLocal)
            })

            it('資料夾名為上層路徑: 整次reject, 不列舉該資料夾', async function() {
                let res = await run('dir', () => ({
                    '.': ['good.txt', { name: '../dirE', dir: true }],
                    './../dirE': ['f.txt'],
                }))
                assertRejected(res, msgLocal)
                let listed = proto === 'FTP' ? res.srv.cmds.filter((s) => /dirE/.test(s)) : res.srv.reqs.filter((v) => v.strs.some((s) => /dirE/.test(s)))
                assert.strict.deepEqual(listed.length, 0)
            })

            //資料夾名為絕對路徑、磁碟代號、UNC或含分隔字元者: 於遞迴列舉該資料夾之前即拒(列舉之後才由落點核對擋下者不算)
            for (let [i, [label, dirNameOf, winOnly]] of [
                ['絕對路徑', (c) => `${c.box.replace(/\\/g, '/')}/ESC-dir`, false],
                ['反斜線', () => 'a\\ESC-dir', false],
                ['磁碟相對(代號後接名稱)', (c) => `${c.box.slice(0, 2)}ESC-dir`, true],
                ['UNC', () => '\\\\localhost\\wftp-no-share\\ESC-dir', false],
            ].entries()) {
                it(`資料夾名為${label}: 整次reject, 不列舉該資料夾`, async function() {
                    if (winOnly && !isWin) {
                        this.skip()
                    }
                    let res = await run(`adir${i}`, (c) => ({
                        '.': ['good.txt', { name: dirNameOf(c), dir: true }],
                        [`./${dirNameOf(c)}`]: ['f.txt'],
                    }))
                    assertRejected(res, msgLocal)
                    let listed = proto === 'FTP' ? res.srv.cmds.filter((s) => /ESC-dir/.test(s)) : res.srv.reqs.filter((v) => v.strs.some((s) => /ESC-dir/.test(s)))
                    assert.strict.deepEqual(listed.length, 0)
                })
            }

            //資料夾名成為本機路徑段, 套同一規則(含levelLimit邊界上不遞迴之資料夾與空資料夾)
            for (let [i, [label, dirName]] of [['保留名NUL', 'NUL'], ['尾端點', 'sub.'], ['冒號', 'x1:d'], ['問號', 'q?d'], ['星號', 'q*d'], ['控制字元U+0001', 'q\u0001d']].entries()) {
                it(`資料夾名為本機不可儲存者(${label}): Windows整次reject, 空資料夾亦同`, async function() {
                    if (!isWin) {
                        this.skip()
                    }
                    let res = await run(`wdir${i}`, () => ({
                        '.': ['good.txt', { name: dirName, dir: true }],
                        [`./${dirName}`]: [],
                    }))
                    assertRejected(res, msgLocal)
                })
            }

            //Windows禁用字元之名稱原先通過名稱檢查, 於寫檔時才失敗(此前已列在前面之檔先寫入); 改後於任何寫檔前整次reject
            it('Windows禁用字元之檔案排在好檔之後: 以固定訊息reject, 排在前之好檔亦未寫入', async function() {
                if (!isWin) {
                    this.skip()
                }
                let res = await run('winfile', () => ({
                    '.': ['good1.txt', { name: 'sub', dir: true }, 'good2.txt'],
                    './sub': ['deep.txt', 'q?.txt'],
                }))
                assertRejected(res, msgLocal)
            })

            it('拒絕後實例仍可用(ls與quit)', async function() {
                let res = await run('after', () => ({ '.': ['good.txt', '../ESC.txt'] }))
                assertRejected(res, msgLocal)
                let ls = await resolved(res.ftp.ls('.'), 'ls')
                assert.strict.deepEqual(ls.map((v) => v.name).sort(), ['../ESC.txt', 'good.txt'])
                await resolved(res.ftp.quit(), 'quit')
            })

            it('僅大小寫不同之兩檔: Windows整次reject, 不寫入任何檔', async function() {
                if (!isWin) {
                    this.skip()
                }
                let res = await run('case', () => ({ '.': ['good.txt', 'a.txt', 'A.TXT'] }))
                assertRejected(res, msgCase)
            })

            it('僅大小寫不同之兩資料夾內同名檔: Windows整次reject', async function() {
                if (!isWin) {
                    this.skip()
                }
                let res = await run('casedir', () => ({
                    '.': [{ name: 'Sub', dir: true }, { name: 'sub', dir: true }],
                    './Sub': ['f.txt'],
                    './sub': ['F.TXT'],
                }))
                assertRejected(res, msgCase)
            })

            it('不同資料夾內大小寫不同之同名檔與重複列舉之同名檔照常同步', async function() {
                let res = await run('caseok', () => ({
                    '.': [{ name: 'x', dir: true }, { name: 'y', dir: true }, 'd.txt', 'd.txt'],
                    './x': ['a.txt'],
                    './y': ['A.TXT'],
                }))
                assert.strict.deepEqual(outcomeOf(res.r), 'resolve')
                assert.strict.deepEqual(tree(res.c.out), ['d.txt', 'keep.txt', 'x/', 'x/a.txt', 'y/', 'y/A.TXT'])
            })

            it('點起首、中段點與空白、中文等一般名稱照常同步, 寫入之內容正確且僅在目標內', async function() {
                let names = ['good.txt', '..a', 'a..b', '.env', 'a b.txt', ' lead.txt', '中文.txt', 'nulx', 'console.log', 'a(b)\'c&d%e#f!g@h+i=j,k;l[m]n{o}p^q`r']
                //FTP之列表解析去除名稱前導空白(parse-listing), 故該名稱只於SFTP斷言
                let list = proto === 'FTP' ? names.filter((v) => v !== ' lead.txt') : names
                let res = await run('benign', () => ({
                    '.': [...list, { name: 'n1', dir: true }],
                    './n1': ['deep.txt'],
                }))
                assert.strict.deepEqual(outcomeOf(res.r), 'resolve')
                assert.strict.deepEqual(res.r.value.num, list.length + 1)
                assert.strict.deepEqual(tree(res.c.out), [...list, 'keep.txt', 'n1/', 'n1/deep.txt'].sort())
                for (let f of [...list, 'n1/deep.txt']) {
                    assert.strict.deepEqual(fs.readFileSync(path.join(res.c.out, f), 'utf8'), PAY, f)
                }
                let outside = (rs) => rs.filter((v) => !v.startsWith('a/b/c/out/') && !v.startsWith('dltemp'))
                assert.strict.deepEqual(outside(tree(res.c.box)), outside(res.before))
            })

            it('levelLimit以下未列舉之層之名稱不影響', async function() {
                let res = await run('level', () => ({
                    '.': ['good.txt', { name: 'sub', dir: true }],
                    './sub': ['../ESC.txt'],
                }), { levelLimit: 1 })
                assert.strict.deepEqual(outcomeOf(res.r), 'resolve')
                assert.strict.deepEqual(tree(res.c.out), ['good.txt', 'keep.txt'])
            })

        })

        describe(`${proto} syncToRemote`, function() {

            let h = null
            beforeEach(function() {
                h = harness()
            })
            afterEach(async function() {
                await h.cleanup()
            })

            let run = async (name, listings) => {
                let c = prepare(`${proto}-up-${name}`)
                let { srv, ftp } = await start(h, proto, c, listings, false)
                let before = tree(c.fdSrv)
                let r = await settleWithin(Promise.resolve().then(() => ftp.syncToRemote(c.fdUp, '.')), 8000)
                return { c, srv, r, before }
            }

            //structural, 非單一名稱: 列舉比對與遞迴列舉以之組成路徑, 整次reject
            let structural = [
                ['上層(../)', '../ESC.txt'],
                ['含子資料夾段', 'sub/ESC.txt'],
                ['絕對路徑', '/ESC.txt'],
                ['上層之資料夾', { name: '../dirE', dir: true }],
                ...(proto === 'FTP' ? [['名稱為..(符號連結列)', { name: '..', link: true }]] : [['空名稱', ''], ['含NUL字元', 'x\u0000y']]),
            ]

            structural.forEach(([label, name], i) => {
                it(`${label}: 整次以固定訊息reject, 未上傳任何檔, 伺服器內容不變`, async function() {
                    let { c, srv, r, before } = await run(`s${i}`, { '.': ['old.txt', name], './../dirE': ['f.txt'] })
                    assert.deepStrictEqual({ outcome: outcomeOf(r), tree: tree(c.fdSrv), stored: stored(proto, srv) }, { outcome: msgEntry, tree: before, stored: 0 })
                })
            })

            it('子資料夾內之敵意名稱: 整次reject, 未上傳', async function() {
                let { c, srv, r, before } = await run('sub', { '.': [{ name: 'sub', dir: true }], './sub': ['../ESC.txt'] })
                assert.deepStrictEqual({ outcome: outcomeOf(r), tree: tree(c.fdSrv), stored: stored(proto, srv) }, { outcome: msgEntry, tree: before, stored: 0 })
            })

            it('只影響本機儲存之名稱(反斜線、冒號、Windows禁用字元、尾端點、保留名、僅大小寫不同)於上傳方向照常同步', async function() {
                //控制字元之檔名只於SFTP斷言(FTP之遠端資料夾名含控制字元者送出前即拒, 檔名不送出, 另由R-ARG之案守住)
                let ctl = proto === 'SFTP' ? ['a\u0001b', 'a\tb'] : []
                let { c, r } = await run('localonly', {
                    '.': ['..\\x', 'x1:s', 'tail.', 'NUL', 'nul.txt', 'a.txt', 'A.TXT', 'a<b', 'a>b', 'a"b', 'a|b', 'a?b', 'a*b', ...ctl, { name: 'q?d\\e', dir: true }],
                    './q?d\\e': ['inner*.txt'],
                })
                assert.strict.deepEqual(outcomeOf(r), 'resolve')
                assert.strict.deepEqual(r.value.num, 1)
                assert.strict.deepEqual(fs.readFileSync(`${c.fdSrv}/up.txt`, 'utf8'), 'upload body')
            })

        })

    }

})
