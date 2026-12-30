//本檔為「遠端字串送出站點」盤點之掃描工具(非測試檔): 以AST(acorn, 由devDependencies之w-package-tools帶入)掃描src, 供unit-remote-arg-entries釘住站點與公開操作之檢查
import { parse } from 'acorn'


//namesClient, 傳輸端連線物件之名稱: 成員鏈任一節為此名者視為連線物件
let namesClient = new Set(['client', 'conn', 'sftp'])

//exempt, 連線物件上不送出任何資料之方法
let exempt = new Set(['on', 'once', 'off', 'removeListener', 'removeAllListeners', 'destroy', 'end'])

//wrappers, 本套件內把字串送往伺服器之中介函數(含以回調取得連線物件之req、reqLink), 其呼叫站點亦列入盤點
let wrappers = new Set(['rawOn', 'reqOn', 'req', 'reqLink', 'statOn', 'cmdOn', 'cmd', 'sendOn', 'putStream', 'sftpMkdirp', 'sftpPutFile', 'sftpGetFile', 'sftpList', 'statRaw', 'ask', 'list', 'listRaw', 'lsNow'])

//callbackWrappers, 其函數引數之參數即連線物件(回調之參數名任意, 亦視為連線物件)
let callbackWrappers = new Set(['req', 'reqLink'])

//libs, 傳輸端函式庫: 其匯入之名稱之建立(new或呼叫)列入盤點
let libs = new Set(['jsftp', 'ssh2', 'ssh2-sftp-client'])


/**
 * 解析ESM原始碼為AST
 *
 * @param {String} code 輸入原始碼
 * @returns {Object} 回傳AST
 */
function parseSrc(code) {
    return parse(code, { ecmaVersion: 'latest', sourceType: 'module' })
}


//walk, 深度優先走訪AST, visit(node, parents)
function walk(node, visit, parents = []) {
    if (node === null || typeof node !== 'object') {
        return
    }
    if (Array.isArray(node)) {
        for (let v of node) {
            walk(v, visit, parents)
        }
        return
    }
    if (typeof node.type !== 'string') {
        return
    }
    visit(node, parents)
    let next = [...parents, node]
    for (let k of Object.keys(node)) {
        walk(node[k], visit, next)
    }
}


//propName, 成員之屬性名: 識別字或字串字面量回名稱, 動態計算回'<computed>'
function propName(m) {
    if (!m.computed && m.property.type === 'Identifier') {
        return m.property.name
    }
    if (m.computed && m.property.type === 'Literal' && typeof m.property.value === 'string') {
        return m.property.value
    }
    return '<computed>'
}


//chain, 識別字或成員鏈之各節名稱; 非此二型者回空陣列
function chain(node) {
    if (node.type === 'Identifier') {
        return [node.name]
    }
    if (node.type === 'ThisExpression') {
        return ['this']
    }
    if (node.type === 'MemberExpression') {
        return [...chain(node.object), propName(node)]
    }
    if (node.type === 'ChainExpression') {
        return chain(node.expression)
    }
    return []
}


//isClientRef, 是否為連線物件之參照(識別字或成員鏈中任一節為連線物件名, 或條件與邏輯運算之任一分支為之)
function isClientRef(node, names = namesClient) {
    if (node === null || node === undefined) {
        return false
    }
    if (node.type === 'ConditionalExpression') {
        return isClientRef(node.consequent, names) || isClientRef(node.alternate, names)
    }
    if (node.type === 'LogicalExpression') {
        return isClientRef(node.left, names) || isClientRef(node.right, names)
    }
    if (node.type !== 'Identifier' && node.type !== 'MemberExpression' && node.type !== 'ChainExpression') {
        return false
    }
    return chain(node).some((s) => names.has(s))
}


//lastName, 呼叫之被呼叫者最末節名稱(識別字或成員)
function lastName(callee) {
    let c = chain(callee)
    return c.length > 0 ? c[c.length - 1] : ''
}


//callbackParams, 各回調(req、reqLink之函數引數)節點 → 其參數名集合
function callbackParams(ast) {
    let rs = new Map()
    walk(ast, (n) => {
        if (n.type !== 'CallExpression' || !callbackWrappers.has(lastName(n.callee))) {
            return
        }
        for (let a of n.arguments) {
            if (a.type === 'ArrowFunctionExpression' || a.type === 'FunctionExpression') {
                rs.set(a, a.params.filter((p) => p.type === 'Identifier').map((p) => p.name))
            }
        }
    })
    return rs
}


/**
 * 盤點原始碼內之送出站點
 *
 * 鍵: 'call:<方法>'(連線物件上之方法呼叫)、'wrap:<函數>'(中介函數呼叫)、'new:<名稱>'(傳輸端函式庫之建立)、'import:<套件>'(動態匯入傳輸端函式庫)、
 * 'alias:<名稱>'(連線物件另立別名、解構或指派, 之後之呼叫可能逃出盤點)、'pass:<被呼叫者>'(連線物件作為引數傳出)
 *
 * @param {String} code 輸入原始碼
 * @returns {Object} 回傳{ <鍵>: <次數> }, 鍵依字母排序
 */
function scanSinks(code) {
    let ast = parseSrc(code)

    //libNames, 自傳輸端函式庫匯入之綁定名
    let libNames = new Set()
    for (let st of ast.body) {
        if (st.type === 'ImportDeclaration' && libs.has(st.source.value)) {
            for (let s of st.specifiers) {
                libNames.add(s.local.name)
            }
        }
    }

    let rs = {}
    let add = (k) => {
        rs[k] = (rs[k] || 0) + 1
    }

    let params = callbackParams(ast)

    walk(ast, (n, parents) => {
        //names, 本節點所在之回調參數併入連線物件名稱
        let extra = parents.flatMap((p) => params.get(p) || [])
        let names = extra.length > 0 ? new Set([...namesClient, ...extra]) : namesClient

        if (n.type === 'CallExpression' || n.type === 'NewExpression') {
            let callee = n.callee
            if (callee.type === 'ChainExpression') {
                callee = callee.expression
            }
            if (callee.type === 'Identifier' && libNames.has(callee.name)) {
                add(`new:${callee.name}`)
            }
            if (n.type === 'CallExpression' && callee.type === 'MemberExpression' && isClientRef(callee.object, names)) {
                let m = propName(callee)
                if (!exempt.has(m)) {
                    add(`call:${m}`)
                }
            }
            if (n.type === 'CallExpression' && wrappers.has(lastName(callee)) && !isClientRef(callee, names)) {
                add(`wrap:${lastName(callee)}`)
            }
            for (let a of n.arguments) {
                let v = a.type === 'SpreadElement' ? a.argument : a
                if (isClientRef(v, names)) {
                    let c = chain(callee)
                    add(`pass:${c.length > 0 ? c.join('.') : '<expr>'}`)
                }
            }
        }
        if (n.type === 'ImportExpression' && n.source.type === 'Literal' && libs.has(n.source.value)) {
            add(`import:${n.source.value}`)
        }
        if (n.type === 'VariableDeclarator' && n.init !== null) {
            let renamed = n.id.type === 'ObjectPattern' && n.id.properties.some((p) => p.type === 'Property' && p.key.type === 'Identifier' && namesClient.has(p.key.name))
            if (renamed || isClientRef(n.init, names)) {
                add(`alias:${n.id.type === 'Identifier' ? n.id.name : '<pattern>'}`)
            }
        }
        if (n.type === 'AssignmentExpression' && isClientRef(n.right, names)) {
            add(`alias:${n.left.type === 'Identifier' ? n.left.name : '<pattern>'}`)
        }
    })

    return Object.fromEntries(Object.keys(rs).sort().map((k) => [k, rs[k]]))
}


//sinksBefore, 檢查呼叫必須先於之呼叫: 重新連線、本機寫入與建立資料夾、送出指令之中介函數與同步流程
let sinksBefore = new Set(['acquire', 'connect', 'reconnect', 'sepTreeFolders', 'statOn', 'rawOn', 'reqOn', 'fsCreateFolder', 'mkdirSync', 'writeFileSync', 'createWriteStream', 'ftpSyncToLocal', 'ftpSyncToRemote', 'uploadViaTemp', 'downloadViaTemp', 'req', 'reqLink', 'withTimeLimit'])


/**
 * 盤點工廠函數所回傳之公開操作: 各操作之參數名、頂層之遠端字串檢查、檢查是否先於送出、是否沿用檢查回傳值、檢查後有無改寫參數、委派呼叫
 *
 * 頂層指函數本體之敘述, 或本體之try區塊且其catch以throw結束(檢查之拋錯不會被吞掉)
 *
 * @param {String} code 輸入原始碼
 * @param {String} factory 輸入工廠函數名, 如'CoreFTP'
 * @returns {Object} 回傳{ <操作名>: { fn, params, checks: [{ method, arg, op, name, first, assigned }], rewritten: [參數名], delegates: [{ callee, arg }] } }
 */
function scanPublicOps(code, factory) {
    let ast = parseSrc(code)

    let fac = ast.body.find((v) => v.type === 'FunctionDeclaration' && v.id.name === factory)
    if (!fac) {
        throw new Error(`factory ${factory} not found`)
    }

    //inner, 工廠內宣告之函數
    let inner = {}
    for (let st of fac.body.body) {
        if (st.type === 'FunctionDeclaration') {
            inner[st.id.name] = st
        }
    }

    //ret, 工廠最後之物件回傳
    let rets = fac.body.body.filter((v) => v.type === 'ReturnStatement' && v.argument !== null && v.argument.type === 'ObjectExpression')
    if (rets.length !== 1) {
        throw new Error('factory must return exactly one object literal')
    }

    let paramName = (p) => {
        if (p.type === 'Identifier') {
            return p.name
        }
        if (p.type === 'AssignmentPattern') {
            return paramName(p.left)
        }
        if (p.type === 'RestElement') {
            return `...${paramName(p.argument)}`
        }
        return '<pattern>'
    }

    //checkOf, 呼叫chkRemoteArg.<method>(arg, op, name)者回其描述
    let checkOf = (e) => {
        if (e === null || e === undefined || e.type !== 'CallExpression' || e.callee.type !== 'MemberExpression') {
            return null
        }
        if (e.callee.object.type !== 'Identifier' || e.callee.object.name !== 'chkRemoteArg') {
            return null
        }
        let [a, b, c] = e.arguments
        return {
            method: propName(e.callee),
            arg: a && a.type === 'Identifier' ? a.name : '<expr>',
            op: b && b.type === 'Literal' ? b.value : '<expr>',
            name: c && c.type === 'Literal' ? c.value : '<expr>',
            start: e.start,
        }
    }

    let analyze = (fn) => {
        //firstSink, 本函數內最早之await或送出呼叫位置
        let firstSink = Infinity
        let delegates = []
        walk(fn.body, (n) => {
            if (n.type === 'AwaitExpression') {
                firstSink = Math.min(firstSink, n.start)
            }
            if (n.type === 'CallExpression') {
                let c = chain(n.callee)
                let last = c.length > 0 ? c[c.length - 1] : ''
                let onClient = n.callee.type === 'MemberExpression' && isClientRef(n.callee.object) && !exempt.has(propName(n.callee))
                if (sinksBefore.has(last) || onClient) {
                    firstSink = Math.min(firstSink, n.start)
                }
                if (c.length === 1 && inner[c[0]] && n.arguments.length > 0 && n.arguments[0].type === 'Identifier') {
                    delegates.push({ callee: c[0], arg: n.arguments[0].name })
                }
            }
        })
        //body, 函數本體之敘述; catch以throw結束之try區塊, 其敘述亦視為本體敘述(拋錯不被吞掉)
        let body = []
        for (let st of (fn.body.type === 'BlockStatement' ? fn.body.body : [])) {
            let h = st.type === 'TryStatement' && st.handler !== null ? st.handler.body.body : []
            if (st.type === 'TryStatement' && st.finalizer === null && h.length > 0 && h[h.length - 1].type === 'ThrowStatement') {
                body.push(...st.block.body)
            }
            else {
                body.push(st)
            }
        }
        //checks, 只認本體敘述之檢查(置於條件、迴圈或吞掉拋錯之try內者不算); assigned表檢查之回傳值指回同一參數
        let checks = []
        for (let st of body) {
            let es = []
            if (st.type === 'ExpressionStatement') {
                let x = st.expression
                if (x.type === 'AssignmentExpression') {
                    es.push({ e: x.right, to: x.left.type === 'Identifier' ? x.left.name : '' })
                }
                else {
                    es.push({ e: x, to: '' })
                }
            }
            else if (st.type === 'VariableDeclaration') {
                es.push(...st.declarations.map((d) => ({ e: d.init, to: d.id.type === 'Identifier' ? d.id.name : '' })))
            }
            for (let { e, to } of es) {
                let c = checkOf(e)
                if (c !== null) {
                    checks.push({ method: c.method, arg: c.arg, op: c.op, name: c.name, first: c.start < firstSink, assigned: to !== '' && to === c.arg, end: e.end })
                }
            }
        }
        //rewritten, 檢查之後又被改寫之參數(送出值即非檢查過之值)
        let rewritten = []
        walk(fn.body, (n) => {
            if (n.type === 'AssignmentExpression' && n.left.type === 'Identifier') {
                let hit = checks.find((c) => c.arg === n.left.name && n.start >= c.end)
                if (hit) {
                    rewritten.push(n.left.name)
                }
            }
        })
        return { checks: checks.map(({ end, ...c }) => c), rewritten, delegates }
    }

    let rs = {}
    for (let p of rets[0].argument.properties) {
        if (p.type !== 'Property' || p.key.type !== 'Identifier') {
            throw new Error('returned object must use plain named properties')
        }
        let fn = null
        let fnName = 'inline'
        if (p.value.type === 'Identifier') {
            fnName = p.value.name
            fn = inner[fnName] || null
        }
        else if (p.value.type === 'ArrowFunctionExpression' || p.value.type === 'FunctionExpression') {
            fn = p.value
        }
        if (fn === null) {
            throw new Error(`can not resolve the function of ${p.key.name}`)
        }
        rs[p.key.name] = { fn: fnName, params: fn.params.map(paramName), ...analyze(fn) }
    }
    return rs
}


export { scanSinks, scanPublicOps }
