import fs from 'fs'
import assert from 'assert'
import { parse } from 'acorn'


//訊息文字不內插輸入值(輸入參數之檢測機制規格V20, 規則R-MSG-01)之盤點守門: src內含空白之樣板字串(人讀訊息)與reject、throw、new Error引數內之樣板字串,
//  只可內插下列程式常數、觀測值(逾時毫秒、大小、代碼)或本套件組出之固定訊息片段; 字串與非字面量之串接於訊息中亦列為違反。新增內插者須先確認其非呼叫端或伺服器給定之值, 再列入清單
describe('unit-error-messages', function() {

    //allowed, 各檔可內插之運算式原文: common為全部檔案, perFile為僅該檔(同名變數於他檔可能是輸入值)
    let common = [
        'op', 'code', 'limit', 'timeLimit', 'msg', 'msgTimeout', 'sfxResidue',
        'size', 'fileSize', 'sizeRemote', 'codeOf(err)',
    ]
    let perFile = {
        'CoreFTP.mjs': ['name', 'msgLocal'], //FTP指令名; msgLocal為wsemi chkPath之固定訊息
        'CoreSFTP.mjs': ['msgLocal'],
        'chkRemoteArg.mjs': ['name'], //參數名
        'ftpSyncToLocal.mjs': ['fileLocal.size', 'fileRemote.size'], //同步結果之reason欄(資料), 只含觀測之大小
        'ftpSyncToRemote.mjs': ['fileLocal.size', 'fileRemote.size'],
        'genOpErr.mjs': ['tail'], //固定詞彙: 呼叫端傳入之字面量後綴(如', fpLocal is not changed')
        'uploadViaTemp.mjs': ['note', 'sfx', 'sfxNote', 'state'], //固定詞彙: note、state為固定訊息片段, sfxNote由note組成, sfx為sfxResidue或空字串
    }

    //wholes, 各檔另允許之整個樣板(逐字): 只供errOrigin(原錯誤), 不作為對外之message
    let wholes = {
        'CoreSFTP.mjs': [['`$', '{err.message} $', '{fd}`'].join('')], //自行列舉時比照ssh2-sftp-client之list組成其原錯誤
    }

    //walk, 深度優先走訪AST, visit(node, inMessage): inMessage表該節點位於reject、throw、new Error之引數內
    let walk = (node, visit, inMessage = false) => {
        if (node === null || typeof node !== 'object') {
            return
        }
        if (Array.isArray(node)) {
            for (let v of node) {
                walk(v, visit, inMessage)
            }
            return
        }
        if (typeof node.type !== 'string') {
            return
        }
        visit(node, inMessage)
        let callee = node.type === 'CallExpression' || node.type === 'NewExpression' ? node.callee : null
        let last = callee === null ? '' : (callee.type === 'MemberExpression' ? callee.property.name : callee.name)
        let next = inMessage || node.type === 'ThrowStatement' || last === 'reject' || (node.type === 'NewExpression' && last === 'Error')
        for (let k of Object.keys(node)) {
            walk(node[k], visit, next)
        }
    }

    let isString = (n) => n.type === 'Literal' && typeof n.value === 'string'
    //isText, 字串字面量且含空白(人讀訊息)
    let isText = (n) => isString(n) && n.value.includes(' ')

    //scan, 回傳違反之描述陣列與掃到之訊息樣板數; extra為該檔另允許之運算式, whole為該檔另允許之整個樣板
    let scan = (code, extra = [], whole = []) => {
        let ast = parse(code, { ecmaVersion: 'latest', sourceType: 'module' })
        let allowed = new Set([...common, ...extra])
        let bad = []
        let n = 0
        walk(ast, (node, inMessage) => {
            if (node.type === 'TemplateLiteral' && (inMessage || node.quasis.some((q) => q.value.raw.includes(' ')))) {
                n++
                if (whole.includes(code.slice(node.start, node.end))) {
                    return
                }
                for (let e of node.expressions) {
                    let src = code.slice(e.start, e.end)
                    if (!allowed.has(src)) {
                        bad.push(`template: ${src}`)
                    }
                }
            }
            if (node.type === 'BinaryExpression' && node.operator === '+') {
                let [a, b] = [node.left, node.right]
                let msgLike = (x, y) => (isText(x) || (inMessage && isString(x))) && y.type !== 'Literal'
                if (msgLike(a, b) || msgLike(b, a)) {
                    bad.push(`concat: ${code.slice(node.start, node.end)}`)
                }
            }
        })
        return { bad, n }
    }

    it('src之訊息樣板只內插允許之值', function() {
        let files = fs.readdirSync('./src', { recursive: true }).map((f) => String(f).replace(/\\/g, '/')).filter((f) => /\.(mjs|js|cjs)$/.test(f))
        assert.ok(files.length >= 10, 'must scan the source files')
        let bad = []
        let n = 0
        for (let f of files) {
            let r = scan(fs.readFileSync(`./src/${f}`, 'utf8'), perFile[f], wholes[f])
            n += r.n
            bad.push(...r.bad.map((v) => `${f}: ${v}`))
        }
        assert.ok(n >= 20, 'must find the message templates')
        assert.strict.deepEqual(bad, [])
    })

    it('掃描器自測: 回顯輸入值之樣板與串接被抓到, 路徑樣板與允許之內插不列', function() {
        let code = `
            function f(fpRemote, opt) {
                let a = \`fpRemote[\${fpRemote}] is not a file\`
                reject(\`value \${opt.port} is invalid\`)
                throw new Error('transportation ' + opt.transportation)
                let b = fpRemote + ' is not a file'
                let c = \`\${fpRemote}/\${opt}\`
                let d = \`\${op}: timeout[\${timeLimit}] \${codeOf(err)}\`
                let e = 'a ' + 'b'
                let g = '/' + fpRemote
                reject(\`fpRemote[\${fpRemote}]\`)
                pm.reject('x:' + fpRemote)
                throw \`\${name}\`
            }
        `
        assert.strict.deepEqual(scan(code).bad, [
            'template: fpRemote',
            'template: opt.port',
            'concat: \'transportation \' + opt.transportation',
            'concat: fpRemote + \' is not a file\'',
            'template: fpRemote',
            'concat: \'x:\' + fpRemote',
            'template: name',
        ])
        assert.strict.deepEqual(scan(['let m = `a $', '{name}`'].join(''), ['name']).bad, [])
    })

})
