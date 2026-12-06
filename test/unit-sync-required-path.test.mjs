import fs from 'fs'
import assert from 'assert'
import w from 'wsemi'
import chkRemoteArg from '../src/chkRemoteArg.mjs'
import ftpTreeFolder from '../src/ftpTreeFolder.mjs'
import ftpTreeFilesInLocalAndRemote from '../src/ftpTreeFilesInLocalAndRemote.mjs'


//必填遠端路徑之檢查函數與列舉模組之防線(規則R-ARG-07, 排程第951項之中1/FT1與FT2)
//規格: 必填之遠端路徑須為非空之原始字串(未給、null、空字串、非字串、包裝字串、物件皆拒, 兩協定一致, dspec S1), 以固定訊息拒絕且不回顯傳入值、不對物件轉字串;
//  通過後依原協定規則檢查(控制字元、首尾空白、資料夾段結尾空白、NUL), 回傳值與原檢查函數相同
//  (第951項前輪FTP曾保留R-ARG-01之非字串轉字串; 續輪依主控裁示收嚴)
describe('unit-sync-required-path', function() {

    let thrown = (fn) => {
        try {
            fn()
        }
        catch (err) {
            return err
        }
        return 'no throw'
    }

    //bads, 必填路徑之無效值
    let bads = [
        ['undefined', undefined],
        ['null', null],
        ['空字串', ''],
        ['數字', 5],
        ['布林', true],
        ['物件', {}],
        ['陣列', ['a']],
        ['包裝字串', new String('a')], // eslint-disable-line no-new-wrappers
        ['符號', Symbol('s')],
    ]
    let msg = 'op: invalid p: must be a non-empty string'

    //具toString與Symbol.toPrimitive之物件: 必填版本不得對其轉字串(檢查之值即使用之值, 非字串一律拒收)
    let nConv = 0
    let objConv = {
        toString: () => {
            nConv++
            return 'one'
        },
        [Symbol.toPrimitive]: () => {
            nConv++
            return 'one'
        },
    }
    bads.push(['具toString之物件', objConv], ['toString回空字串之物件', { toString: () => '' }], ['空陣列', []], ['數字0', 0])

    describe('chkRemoteArg之必填版本(ftpPathReq、ftpPathDirsReq、sftpReq)', function() {

        //規格(排程第951項續輪, dspec 輸入參數之檢測機制 S1): 必填之路徑須為非空之原始字串; 兩協定一致, 非字串(含FTP之數字、陣列、具toString之物件、包裝字串)一律拒收
        for (let fn of ['ftpPathReq', 'ftpPathDirsReq', 'sftpReq']) {

            it(`${fn}: 未給(undefined、null)、空字串與非字串(數字、布林、物件、陣列、包裝字串、符號)皆拋出固定訊息, 不回顯傳入值, 不對物件轉字串`, function() {
                nConv = 0
                for (let [label, v] of bads) {
                    assert.strict.deepEqual(thrown(() => chkRemoteArg[fn](v, 'op', 'p')), msg, label)
                }
                assert.strict.deepEqual(nConv, 0, 'toString與Symbol.toPrimitive不得被呼叫')
            })

        }

        it('ftpPathReq: 有效字串依ftpPath之規則(控制字元、首尾空白)檢查並回傳原值', function() {
            assert.strict.deepEqual(chkRemoteArg.ftpPathReq('a b/c', 'op', 'p'), 'a b/c')
            assert.strict.deepEqual(chkRemoteArg.ftpPathReq('.', 'op', 'p'), '.')
            assert.strict.deepEqual(thrown(() => chkRemoteArg.ftpPathReq('a\r\nb', 'op', 'p')), 'op: invalid p: must not contain control characters')
            assert.strict.deepEqual(thrown(() => chkRemoteArg.ftpPathReq('a ', 'op', 'p')), 'op: invalid p: must not start or end with whitespace characters')
            assert.strict.deepEqual(thrown(() => chkRemoteArg.ftpPathReq(' ', 'op', 'p')), 'op: invalid p: must not start or end with whitespace characters', '純空白為非空字串, 由首尾空白規則拒絕')
        })

        it('ftpPathDirsReq: 有效字串依ftpPathDirs之規則(含資料夾段結尾空白)檢查並回傳原值', function() {
            assert.strict.deepEqual(chkRemoteArg.ftpPathDirsReq('a/b c/d', 'op', 'p'), 'a/b c/d')
            assert.strict.deepEqual(thrown(() => chkRemoteArg.ftpPathDirsReq('a /b', 'op', 'p')), 'op: invalid p: must not contain folder names ending with whitespace characters')
            assert.strict.deepEqual(thrown(() => chkRemoteArg.ftpPathDirsReq('a\0b', 'op', 'p')), 'op: invalid p: must not contain control characters')
        })

        it('sftpReq: 有效字串僅拒NUL, 其餘(換行、首尾空白)原樣放行並回傳原值', function() {
            assert.strict.deepEqual(chkRemoteArg.sftpReq('a\r\nb ', 'op', 'p'), 'a\r\nb ')
            assert.strict.deepEqual(thrown(() => chkRemoteArg.sftpReq('a\0b', 'op', 'p')), 'op: invalid p: must not contain a NUL character')
        })

    })

    describe('ftpTreeFolder之fd', function() {

        let ftpLs = async () => []
        let checkName = () => {}

        it('未給或無效即reject, 不呼叫ftpLs(改前: undefined使ftpLs改列目前資料夾, 路徑組成"undefined/名稱")', async function() {
            for (let [label, v] of bads) {
                let n = 0
                let e = await ftpTreeFolder(v, async () => {
                    n++
                    return []
                }, { checkName }).then(() => 'resolve', (err) => err)
                assert.strict.deepEqual(e, 'ftpTreeFolder: invalid fd: must be a non-empty string', label)
                assert.strict.deepEqual(n, 0, `${label}: 不得呼叫ftpLs`)
            }
        })

        it('有效之fd照舊列舉(護欄案)', async function() {
            let r = await ftpTreeFolder('.', async () => [{ name: 'f', isFolder: false }], { checkName })
            assert.strict.deepEqual(r.map((v) => v.rpath), ['./f'])
            assert.strict.deepEqual(await ftpTreeFolder('./x', ftpLs, { checkName }), [])
        })

    })

    describe('ftpTreeFilesInLocalAndRemote之fdRemote', function() {

        let fdBase = './test/_tmp/unit-sync-required-path'

        before(function() {
            w.fsCleanFolder(`${fdBase}/local`)
            fs.writeFileSync(`${fdBase}/local/a.txt`, 'a', 'utf8')
        })

        after(function() {
            w.fsDeleteFolder(fdBase)
        })

        for (let [toRemote, op] of [[false, 'ftpSyncToLocal'], [true, 'ftpSyncToRemote']]) {

            it(`${op}方向: fdRemote未給或無效即reject, 不呼叫ftpLs`, async function() {
                for (let [label, v] of bads) {
                    let n = 0
                    let e = await ftpTreeFilesInLocalAndRemote(v, `${fdBase}/local`, {
                        ftpLs: async () => {
                            n++
                            return []
                        },
                        toRemote,
                    }).then(() => 'resolve', (err) => err)
                    assert.strict.deepEqual(e, `${op}: invalid fdRemote: must be a non-empty string`, label)
                    assert.strict.deepEqual(n, 0, `${label}: 不得呼叫ftpLs`)
                }
            })

        }

        it('有效之fdRemote照舊(護欄案)', async function() {
            let r = await ftpTreeFilesInLocalAndRemote('.', `${fdBase}/local`, { ftpLs: async () => [], toRemote: true })
            assert.strict.deepEqual(r.fsLocal.map((v) => v.rpath), ['./a.txt'])
        })

    })

})
