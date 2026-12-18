import assert from 'assert'
import chkRemoteArg from '../src/chkRemoteArg.mjs'


//遠端字串檢查之單一函數(規則R-ARG-01、R-ARG-02、R-ARG-04)
describe('unit-remote-arg-check', function() {

    let thrown = (fn) => {
        try {
            fn()
        }
        catch (err) {
            return err
        }
        return 'no throw'
    }

    let msgCtl = 'op: invalid p: must not contain control characters'
    let msgStr = 'op: invalid p: must be a string'

    describe('hasCtl之全部碼位', function() {

        it('U+0000～U+001F與U+007F為控制字元, 其餘U+0020～U+3000之碼位與U+FEFF、代理字元皆放行', function() {
            let hit = []
            for (let c = 0; c <= 0x3000; c++) {
                if (chkRemoteArg.hasCtl(`a${String.fromCharCode(c)}b`)) {
                    hit.push(c)
                }
            }
            let exp = []
            for (let c = 0; c <= 0x1F; c++) {
                exp.push(c)
            }
            exp.push(0x7F)
            assert.strict.deepEqual(hit, exp)
            for (let c of [0xD800, 0xDFFF, 0xFEFF, 0xFFFF]) {
                assert.strict.deepEqual(chkRemoteArg.hasCtl(String.fromCharCode(c)), false)
            }
        })

        it('空字串放行, 位置不限(首、中、尾)', function() {
            assert.strict.deepEqual(chkRemoteArg.hasCtl(''), false)
            assert.strict.deepEqual(['\rab', 'a\rb', 'ab\r', '\r'].map((s) => chkRemoteArg.hasCtl(s)), [true, true, true, true])
        })

    })

    describe('ftp', function() {

        it('字串與空字串原樣回傳, undefined與null原樣', function() {
            for (let v of ['a/b', '', '中 文', undefined, null]) {
                assert.strict.deepEqual(chkRemoteArg.ftp(v, 'op', 'p'), v)
            }
        })

        it('含任一控制字元者拋出固定訊息, 訊息不含傳入值', function() {
            for (let c = 0; c <= 0x1F; c++) {
                assert.strict.deepEqual(thrown(() => chkRemoteArg.ftp(`secret${String.fromCharCode(c)}`, 'op', 'p')), msgCtl)
            }
            assert.strict.deepEqual(thrown(() => chkRemoteArg.ftp('secret\x7F', 'op', 'p')), msgCtl)
        })

        it('非字串值轉字串一次後檢查並回傳該字串', function() {
            assert.strict.deepEqual(chkRemoteArg.ftp(2024, 'op', 'p'), '2024')
            assert.strict.deepEqual(chkRemoteArg.ftp(false, 'op', 'p'), 'false')
            assert.strict.deepEqual(chkRemoteArg.ftp(['a', 'b'], 'op', 'p'), 'a,b')
            let k = 0
            let obj = { toString: () => (k++ === 0 ? 'one' : 'two\r\n') }
            assert.strict.deepEqual(chkRemoteArg.ftp(obj, 'op', 'p'), 'one')
            assert.strict.deepEqual(k, 1)
            assert.strict.deepEqual(thrown(() => chkRemoteArg.ftp(['a\nb'], 'op', 'p')), msgCtl)
        })

        it('包裝字串物件取toString之值檢查並回傳原始字串', function() {
            let s = chkRemoteArg.ftp(new String('abc'), 'op', 'p') // eslint-disable-line no-new-wrappers
            assert.strict.deepEqual(typeof s, 'string')
            assert.strict.deepEqual(s, 'abc')
            assert.strict.deepEqual(thrown(() => chkRemoteArg.ftp(new String('a\r'), 'op', 'p')), msgCtl) // eslint-disable-line no-new-wrappers
        })

        it('無法轉為字串者拋出固定訊息', function() {
            let bad = [Symbol('s'), {
                toString: () => {
                    throw new Error('boom')
                },
            }, Object.create(null)]
            for (let v of bad) {
                assert.ok(thrown(() => chkRemoteArg.ftp(v, 'op', 'p')) === msgStr, 'must throw the fixed message')
            }
        })

    })

    describe('ftpRpathLocal', function() {

        it('控制字元拋出固定訊息, 其餘原樣回傳', function() {
            assert.strict.deepEqual(chkRemoteArg.ftpRpathLocal('./a/b.txt', 'op'), './a/b.txt')
            for (let c of ['\r', '\n', '\x00', '\x7F', '\t']) {
                assert.strict.deepEqual(thrown(() => chkRemoteArg.ftpRpathLocal(`./a${c}b`, 'op')), 'op: invalid fdLocal: must not contain file or folder names with control characters')
            }
        })

    })

    //規則R-ARG-06: jsftp整串trim, 首尾(String.prototype.trim定義之空白)與資料夾段結尾含之者拒絕
    describe('ftpPath與ftpPathDirs', function() {

        let msgEdge = 'op: invalid p: must not start or end with whitespace characters'
        let msgDirs = 'op: invalid p: must not contain folder names ending with whitespace characters'

        //ws, String.prototype.trim於U+0000～U+FFFF會修剪、且非控制字元之碼位
        let ws = []
        for (let c = 0; c <= 0xFFFF; c++) {
            if (`a${String.fromCharCode(c)}`.trim() === 'a' && c > 0x1F) {
                ws.push(String.fromCharCode(c))
            }
        }

        it('trim定義之空白(控制字元外)恰20個碼位', function() {
            assert.strict.deepEqual(ws.length, 20)
        })

        it('首或尾含任一trim定義之空白者拋出固定訊息, 訊息不含傳入值', function() {
            for (let c of ws) {
                for (let v of [`secret${c}`, `${c}secret`, c, `${c}${c}`]) {
                    assert.strict.deepEqual(thrown(() => chkRemoteArg.ftpPath(v, 'op', 'p')), msgEdge, JSON.stringify(v))
                    assert.strict.deepEqual(thrown(() => chkRemoteArg.ftpPathDirs(v, 'op', 'p')), msgEdge, JSON.stringify(v))
                }
            }
        })

        it('控制字元之訊息優先於空白', function() {
            assert.strict.deepEqual(thrown(() => chkRemoteArg.ftpPath('a\r\n ', 'op', 'p')), msgCtl)
            assert.strict.deepEqual(thrown(() => chkRemoteArg.ftpPathDirs('\ta', 'op', 'p')), msgCtl)
        })

        it('中段空白、非trim定義之字元與空字串放行並回傳原值, undefined與null原樣', function() {
            for (let v of ['a b', 'a/ b', 'x\u0085', '\u0085x', 'x\u{180E}', 'x\u{200B}', 'a /b', '', './a', '/a/b', undefined, null]) {
                assert.strict.deepEqual(chkRemoteArg.ftpPath(v, 'op', 'p'), v, JSON.stringify(v))
            }
            for (let v of ['a b', 'a/ b', 'x\u0085/y', 'a/b', '', undefined, null]) {
                assert.strict.deepEqual(chkRemoteArg.ftpPathDirs(v, 'op', 'p'), v, JSON.stringify(v))
            }
        })

        it('非字串轉字串後檢查並回傳該字串', function() {
            assert.strict.deepEqual(chkRemoteArg.ftpPath(2024, 'op', 'p'), '2024')
            assert.strict.deepEqual(thrown(() => chkRemoteArg.ftpPath(['a '], 'op', 'p')), msgEdge)
            assert.strict.deepEqual(thrown(() => chkRemoteArg.ftpPathDirs(['a /b'], 'op', 'p')), msgDirs)
        })

        it('ftpPathDirs: 非最末之任一段結尾含空白者拋出固定訊息; 最末段與段首空白不在此判定', function() {
            for (let c of ws) {
                for (let v of [`d${c}/f`, `x/d${c}/f`, `/d${c}/f`, `x/${c}/f`, `d${c}/`]) {
                    assert.strict.deepEqual(thrown(() => chkRemoteArg.ftpPathDirs(v, 'op', 'p')), msgDirs, JSON.stringify(v))
                }
                assert.strict.deepEqual(chkRemoteArg.ftpPathDirs(`x/${c}f`, 'op', 'p'), `x/${c}f`)
                assert.strict.deepEqual(chkRemoteArg.ftpPathDirs(`a/${c}d/f`, 'op', 'p'), `a/${c}d/f`)
            }
        })

    })

    describe('ftpRpathLocal之空白', function() {

        let msg = 'op: invalid fdLocal: must not contain file or folder names ending with whitespace characters'

        it('任一段(含最末)結尾含空白者拋出固定訊息, 段首與中段空白原樣回傳', function() {
            for (let v of ['./a ', './a\u{3000}', './d /f', '/x/d\u{A0}/f', './a/b ']) {
                assert.strict.deepEqual(thrown(() => chkRemoteArg.ftpRpathLocal(v, 'op')), msg, JSON.stringify(v))
            }
            for (let v of ['./ a', './d/ f', './a b/c', './x\u0085', '/a/b']) {
                assert.strict.deepEqual(chkRemoteArg.ftpRpathLocal(v, 'op'), v, JSON.stringify(v))
            }
        })

    })

    //ls之非必填路徑: 未給(undefined、null)取預設'.', 給了須為非空之原始字串(dspec S1), 其後沿用各協定之字元檢查
    describe('ftpPathOpt與sftpOpt', function() {

        let msgReq = 'op: invalid p: must be a non-empty string'

        it('undefined與null取預設「.」, 非空字串原樣回傳', function() {
            for (let fn of [chkRemoteArg.ftpPathOpt, chkRemoteArg.sftpOpt]) {
                assert.strict.deepEqual([undefined, null, 'a/b'].map((v) => fn(v, 'op', 'p')), ['.', '.', 'a/b'])
            }
        })

        it('空字串與非字串(數字、布林、陣列、物件、包裝字串、符號)拋固定訊息, 不轉字串', function() {
            let k = 0
            let obj = {
                toString: () => {
                    k++
                    return 'a'
                },
            }
            // eslint-disable-next-line no-new-wrappers
            let vs = ['', 0, 2024, false, ['a'], {}, obj, new String('a'), Symbol('s')]
            for (let fn of [chkRemoteArg.ftpPathOpt, chkRemoteArg.sftpOpt]) {
                for (let v of vs) {
                    assert.ok(thrown(() => fn(v, 'op', 'p')) === msgReq, 'must throw the fixed message')
                }
            }
            assert.strict.deepEqual(k, 0)
        })

        it('字元檢查照各協定: FTP拒控制字元與首尾空白, SFTP只拒NUL', function() {
            assert.strict.deepEqual(thrown(() => chkRemoteArg.ftpPathOpt('a\r\n', 'op', 'p')), msgCtl)
            assert.strict.deepEqual(thrown(() => chkRemoteArg.ftpPathOpt('a ', 'op', 'p')), 'op: invalid p: must not start or end with whitespace characters')
            assert.strict.deepEqual(chkRemoteArg.sftpOpt('a\r\n ', 'op', 'p'), 'a\r\n ')
            assert.strict.deepEqual(thrown(() => chkRemoteArg.sftpOpt('a\x00', 'op', 'p')), 'op: invalid p: must not contain a NUL character')
        })

    })

    describe('sftp', function() {

        it('只拒絕NUL, 其餘控制字元與非字串原樣回傳', function() {
            for (let v of ['a\r\nb', 'a\x01', 'a\x7F', 'a/b', '', undefined, null, 5]) {
                assert.strict.deepEqual(chkRemoteArg.sftp(v, 'op', 'p'), v)
            }
            let obj = {}
            assert.strict.deepEqual(chkRemoteArg.sftp(obj, 'op', 'p') === obj, true)
            for (let v of ['\x00', 'a\x00', '\x00a', 'a\x00b']) {
                assert.strict.deepEqual(thrown(() => chkRemoteArg.sftp(v, 'op', 'p')), 'op: invalid p: must not contain a NUL character')
            }
        })

    })

})
