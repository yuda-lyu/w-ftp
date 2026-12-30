import fs from 'fs'
import assert from 'assert/strict'
import { parse } from 'acorn'


//以捕捉到之錯誤值判斷成敗之守門(規則R-MSG-04): `.catch((err) => { errX = err })`之後以`errX !== null`判斷者, 失敗值為null或undefined時會當成成功而繼續;
//  改為直接await(失敗即拋出)或另記旗標. 允許者以各檔數釘住, 須說明失敗值必不為null
describe('unit-catch-assign', function() {

    //scan, 原始碼內catch之參數(try之catch與promise之.catch、.then第2引數)原樣賦給外部變數之處, 回傳變數名陣列
    let scan = (code) => {
        let rs = []
        let assigned = (body, name) => {
            let walk = (n) => {
                if (n === null || typeof n !== 'object') {
                    return
                }
                if (Array.isArray(n)) {
                    n.forEach(walk)
                    return
                }
                if (typeof n.type !== 'string') {
                    return
                }
                if (n.type === 'AssignmentExpression' && n.right.type === 'Identifier' && n.right.name === name) {
                    rs.push(code.slice(n.left.start, n.left.end))
                }
                Object.keys(n).forEach((k) => walk(n[k]))
            }
            walk(body)
        }
        let isFn = (n) => n && (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression') && n.params.length > 0 && n.params[0].type === 'Identifier'
        let visit = (n) => {
            if (n === null || typeof n !== 'object') {
                return
            }
            if (Array.isArray(n)) {
                n.forEach(visit)
                return
            }
            if (typeof n.type !== 'string') {
                return
            }
            if (n.type === 'CatchClause' && n.param !== null && n.param.type === 'Identifier') {
                assigned(n.body, n.param.name)
            }
            if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression') {
                let fn = n.callee.property.name === 'catch' ? n.arguments[0] : (n.callee.property.name === 'then' ? n.arguments[1] : null)
                if (isFn(fn)) {
                    assigned(fn.body, fn.params[0].name)
                }
            }
            Object.keys(n).forEach((k) => visit(n[k]))
        }
        visit(parse(code, { ecmaVersion: 'latest', sourceType: 'module' }).body)
        return rs
    }

    //allowed, errSize與errRename皆先經isReply(錯誤帶數字代碼)才記下, 必為物件
    let allowed = { 'CoreFTP.mjs': ['errSize'], 'uploadViaTemp.mjs': ['errRename'] }

    it('src內不以捕捉到之錯誤值作為成敗之標記(掃描器先以正例自測)', function() {
        assert.deepEqual(scan(`
            async function f() {
                let e1 = null
                let r = await g().catch((err) => { e1 = err })
                await g().then(null, function(e) { st.e2 = e })
                try { g() } catch (e) { e3 = e }
                await g().catch((err) => Promise.reject(err))
                await g().catch((err) => { msg = String(err) })
                try { g() } catch (e) { throw e }
            }
        `), ['e1', 'st.e2', 'e3'])
        let actual = {}
        let files = fs.readdirSync('./src').filter((f) => f.endsWith('.mjs'))
        assert.ok(files.length >= 10, 'must scan the source files')
        for (let f of files) {
            let rs = scan(fs.readFileSync(`./src/${f}`, 'utf8'))
            if (rs.length > 0) {
                actual[f] = rs
            }
        }
        assert.deepEqual(actual, allowed)
    })

})
