import path from 'path'
import assert from 'assert'
import w from 'wsemi'
import isPathInside from 'wsemi/src/isPathInside.mjs'
import chkServerName from '../src/chkServerName.mjs'
import ftpTreeFilesInLocalAndRemote from '../src/ftpTreeFilesInLocalAndRemote.mjs'


//伺服器回報之名稱(列舉結果)組成路徑前之檢查(規則R-SN-01～R-SN-03): 單一名稱、本機(Windows)能否原樣儲存、落點在fdLocal內、僅大小寫不同之衝突;
//  本機可儲存性與落點之判定改用wsemi isFileName、isPathInside, 本檔以表列案守住改用後之判定
describe('unit-server-name', function() {

    //keep, 各平台皆須接受之名稱(含點起首、中段點與空白、非ASCII、U+007F、U+0085等)
    let keep = ['a.txt', '..a', 'a..b', '.env', '.a', 'a b.txt', ' a', 'name.with.dots', '中文.txt', 'x\u007F', 'x\u0085', 'a\u00A0', 'a\u3000', 'nulx', 'xnul', 'com10', 'lpt', 'console.log', 'auxiliary', 'COM', '~$a.docx', 'LONGFI~1.TXT', '-', '$', 'a(b)\'c&d%e#f!g@h+i=j,k;l[m]n{o}p^q`r']

    //winChars, Windows檔名不允許之字元(冒號以外): < > " | ? * 與控制字元U+0001～U+001F; 非Windows為合法檔名字元
    let winChars = ['<', '>', '"', '|', '?', '*', ...Array.from({ length: 31 }, (v, i) => String.fromCharCode(i + 1))]

    //posixKeep, 只於非Windows接受之名稱(該平台為合法檔名)
    let posixKeep = ['C:x', 'q:s', 'a.txt:s1', 'a.txt::$DATA', '.a.', 'a.', 'a ', '... ', '.. ', '...', 'NUL', 'nul.txt', 'COM1', 'con .txt', 'CONIN$', 'aux.c', ...winChars.flatMap((c) => [c, `a${c}b.txt`])]

    //backslash, 含反斜線之名稱: 下載方向各平台皆拒(isFileName), 上傳方向(遠端名稱)可用
    let backslash = ['\\', '..\\x', 'a\\b', 'a\\..\\..\\x', '\\abs', 'C:\\x', '\\\\host\\share\\x', '\\\\?\\C:\\x']

    //bad, 任何平台皆拒絕(非單一名稱)
    let bad = ['', '.', '..', '../x', '/abs', 'a/b', 'a/../../x', '//host/share/x', 'x\u0000y', '/', 'a/']

    //notString, 非字串之列舉名稱(含isFileName另收之有限數字與bigint)
    let notString = [undefined, null, 1, 0, 10n, 1.5, NaN, true, ['a'], { toString: () => 'a' }]

    describe('isEntry(單一名稱, 上傳方向之遠端名稱)', function() {

        it('非字串、空字串、「.」「..」、含「/」或NUL者為否', function() {
            for (let v of [...bad, ...notString]) {
                assert.ok(chkServerName.isEntry(v) === false, `must reject: ${JSON.stringify(String(v))}`)
            }
        })

        it('一般名稱、含反斜線、冒號、Windows禁用字元與只在Windows不可用之名稱為是(遠端合法檔名)', function() {
            for (let v of [...keep, ...posixKeep, ...backslash]) {
                assert.ok(chkServerName.isEntry(v) === true, `must accept: ${JSON.stringify(v)}`)
            }
        })

    })

    describe('isSavable(本機能否原樣儲存為單一項目)', function() {

        it('win32: 非單一名稱、反斜線、冒號、Windows禁用字元與控制字元、尾端點或空白、保留裝置名(含加副檔名、大小寫、上標數字)皆為否', function() {
            let reserved = ['CON', 'con', 'PRN', 'AUX', 'aux', 'NUL', 'Nul', 'nul.txt', 'NUL.tar.gz', 'con .txt', 'CONIN$', 'conout$.log', 'COM0', 'COM1', 'com9.dat', 'LPT0', 'lpt1', 'LPT9.log', 'COM\u00B9', 'com\u00B2', 'LPT\u00B3.x']
            let win = [...bad, ...posixKeep, ...backslash, ...reserved, 'a . ', 'a  ', 'a..', 'b. ', ' ..', ' . ', 'a?.', 'q* ']
            for (let v of win) {
                assert.ok(chkServerName.isSavable(v, 'win32') === false, `must reject: ${JSON.stringify(v)}`)
            }
        })

        it('win32: 一般名稱為是', function() {
            for (let v of keep) {
                assert.ok(chkServerName.isSavable(v, 'win32') === true, `must accept: ${JSON.stringify(v)}`)
            }
        })

        it('非win32: 拒非單一名稱與反斜線, 冒號、Windows禁用字元與其他Windows之限制不套用', function() {
            for (let p of ['linux', 'darwin']) {
                for (let v of [...keep, ...posixKeep]) {
                    assert.ok(chkServerName.isSavable(v, p) === true, `${p} must accept: ${JSON.stringify(v)}`)
                }
                for (let v of [...bad, ...backslash]) {
                    assert.ok(chkServerName.isSavable(v, p) === false, `${p} must reject: ${JSON.stringify(v)}`)
                }
            }
        })

        it('非字串者各平台為否(有限數字與bigint亦同)', function() {
            for (let p of ['win32', 'linux', 'darwin', undefined]) {
                for (let v of notString) {
                    assert.ok(chkServerName.isSavable(v, p) === false, `${p} must reject: ${typeof v}`)
                }
            }
        })

        it('未給platform時依目前行程之平台', function() {
            let isWin = process.platform === 'win32'
            for (let v of ['a:b', 'a?b', 'a\u0001b', 'a.', 'NUL']) {
                assert.ok(chkServerName.isSavable(v) === !isWin, JSON.stringify(v))
            }
            assert.ok(chkServerName.isSavable('a\\b') === false)
            assert.ok(chkServerName.isSavable('a.txt') === true)
        })

    })

    describe('isPathInside(wsemi; 下載落點須解析後位於fdLocal之內)', function() {

        //win32與posix之路徑模組分別驗證; 比對須以解析後之相對路徑, 不得以字串前綴
        let cases = [
            ['win32', 'C:\\r\\out', [
                ['C:\\r\\out\\a', true],
                ['C:\\r\\out\\a\\b', true],
                ['C:\\r\\out\\..a', true],
                ['C:\\r\\OUT\\a', true], //Windows路徑不分大小寫
                ['c:\\r\\out\\a', true],
                ['C:\\r\\out', false], //資料夾本身
                ['C:\\r\\out\\', false],
                ['C:\\r', false],
                ['C:\\r\\out-evil\\a', false], //前綴字串相同之兄弟資料夾
                ['C:\\r\\outx', false],
                ['C:\\r\\out\\..\\x', false], //未正規化: 字串以資料夾起首而實際在外
                ['C:\\r\\out\\a\\..\\..\\x', false],
                ['C:\\x', false],
                ['D:\\r\\out\\a', false],
                ['\\\\host\\share\\x', false],
            ]],
            ['posix', '/r/out', [
                ['/r/out/a', true],
                ['/r/out/a/b', true],
                ['/r/out/..a', true],
                ['/r/out', false],
                ['/r', false],
                ['/r/out-evil/a', false],
                ['/r/outx', false],
                ['/r/out/../x', false],
                ['/r/out/a/../../x', false],
                ['/x', false],
                ['/r/OUT/a', false], //posix路徑分大小寫
            ]],
        ]

        for (let [name, fd, list] of cases) {
            it(`${name}路徑規則`, function() {
                let got = list.map(([fp]) => [fp, isPathInside(fd, fp, { path: path[name] })])
                assert.strict.deepEqual(got, list)
            })
        }

        it('未給路徑模組時用本機之path', function() {
            let fd = path.resolve('./x/out')
            assert.strict.deepEqual([isPathInside(fd, path.join(fd, 'a')), isPathInside(fd, path.resolve(fd, '../a'))], [true, false])
        })

    })

    //落點核對之接線: 改前以「遠端資料夾值於組合rpath與由rpath剝除時字串不同」(toString每次回不同字串之物件)驅動, 使名稱檢查擋不到、只有解析結果核對抓得到;
    //  第951項起fdRemote須為非空字串(規則R-ARG-07, ftpTreeFilesInLocalAndRemote於入口即拒非字串), 字串值於組合與剝除時恆相同, 落點核對於合法輸入下不可達(縱深防禦, 無法以公開輸入驅動),
    //  故原三案改為驗證同一組輸入被必填檢查擋下(固定訊息, 不呼叫ftpLs), 落點核對本身(isPathInside之判定)由wsemi之測試守住
    describe('落點核對之接線(原以非字串fdRemote驅動, 第951項起改為必填檢查擋下)', function() {

        let fdBase = './test/_tmp/unit-server-name'

        before(function() {
            w.fsCleanFolder(`${fdBase}/out`)
        })

        after(function() {
            w.fsDeleteFolder(fdBase)
        })

        //first, second為遠端資料夾值先後兩次轉字串之結果(組合rpath與由rpath剝除)
        for (let [label, first, second] of [['上層', '../..', ''], ['前綴相同之兄弟資料夾', '../../out-evil', ''], ['落點為fdLocal本身', 'x', 'x/f']]) {

            it(`名稱皆合格而本機路徑將落在fdLocal之外之非字串fdRemote(${label}): 於入口以固定訊息reject, 不呼叫ftpLs`, async function() {
                let k = 0
                let fdRemote = { toString: () => (k++ === 0 ? first : second) }
                let n = 0
                let r = await ftpTreeFilesInLocalAndRemote(fdRemote, `${fdBase}/out`, {
                    ftpLs: async () => {
                        n++
                        return [{ name: 'f', isFolder: false }]
                    },
                })
                    .then(() => 'resolve', (err) => err)
                assert.strict.deepEqual(r, 'ftpSyncToLocal: invalid fdRemote: must be a non-empty string')
                assert.strict.deepEqual(n, 0)
                assert.strict.deepEqual(k, 0, 'toString不得被呼叫(不轉字串)')
            })

        }

    })

    describe('hasCaseClash(不分大小寫之平台上, 不同之遠端路徑落在同一本機路徑)', function() {

        let v = (rpath, lpath) => ({ rpath, lpath })

        it('win32: 僅大小寫不同之兩本機路徑(含資料夾名不同)為是', function() {
            assert.ok(chkServerName.hasCaseClash([v('./a.txt', 'C:\\o\\a.txt'), v('./A.TXT', 'C:\\o\\A.TXT')], 'win32'))
            assert.ok(chkServerName.hasCaseClash([v('./Sub/a', 'C:\\o\\Sub\\a'), v('./sub/A', 'C:\\o\\sub\\A')], 'win32'))
            assert.ok(chkServerName.hasCaseClash([v('./x', 'C:\\o\\x'), v('./é', 'C:\\o\\é'), v('./É', 'C:\\o\\É')], 'win32'))
            //NTFS實測視為同一檔之希臘字母(其完整大寫為兩字元, 以大寫比對會漏判)
            assert.ok(chkServerName.hasCaseClash([v('./a', 'C:\\o\\\u{1FB3}'), v('./b', 'C:\\o\\\u{1FBC}')], 'win32'))
        })

        it('win32: NTFS實測視為不同檔之字母(無點i與i、長s與s、微號與希臘mu、詞尾sigma)為否', function() {
            for (let [a, b] of [['\u{131}', 'i'], ['\u{17F}', 's'], ['\u{B5}', '\u{3BC}'], ['\u{3C2}', '\u{3C3}']]) {
                assert.ok(!chkServerName.hasCaseClash([v('./a', `C:\\o\\k${a}`), v('./b', `C:\\o\\k${b}`)], 'win32'), `${a.codePointAt(0)}與${b.codePointAt(0)}`)
            }
        })

        it('win32: 路徑不同、或遠端路徑完全相同之重複列舉為否', function() {
            assert.ok(!chkServerName.hasCaseClash([], 'win32'))
            assert.ok(!chkServerName.hasCaseClash([v('./a', 'C:\\o\\a'), v('./b', 'C:\\o\\b'), v('./x/a', 'C:\\o\\x\\a'), v('./y/A', 'C:\\o\\y\\A')], 'win32'))
            assert.ok(!chkServerName.hasCaseClash([v('./d', 'C:\\o\\d'), v('./d', 'C:\\o\\d')], 'win32'))
            assert.ok(!chkServerName.hasCaseClash([v('./ß', 'C:\\o\\ß'), v('./ss', 'C:\\o\\ss')], 'win32'), 'ß與ss於NTFS為不同名稱')
        })

        it('非win32: 一律為否', function() {
            for (let p of ['linux', 'darwin']) {
                assert.ok(!chkServerName.hasCaseClash([v('./a', '/o/a'), v('./A', '/o/A')], p))
            }
        })

    })

})
