import fs from 'fs'
import assert from 'assert'
import { parse } from 'acorn'
import callUserCb from '../src/callUserCb.mjs'


//呼叫使用端回調之共用函數callUserCb(排程第951項續輪, 規則R-DL-11)
//規格: 回調之同步拋錯與回傳之rejected promise(含thenable之then拋錯、取then拋錯)一律忽略, 不拋錯、不產生unhandledRejection、不回傳回調之值;
//  進度回調(cbProcess)之全部呼叫點皆經它(原始碼不得直接呼叫cbProcess)
describe('unit-call-user-cb', function() {

    //collect, 收集unhandledRejection: 案內以process.on收集, 讓出事件迴圈後斷言(mocha對案內之unhandledRejection不判失敗, 須自行收集; skill role-coder-for-test §10 第 7 點)
    //  收集器對同一拒絕可能收到2次, 故以Set去重後比對
    let collect = async (fn) => {
        let got = []
        let on = (err) => {
            got.push(String(err))
        }
        process.on('unhandledRejection', on)
        try {
            await fn()
            for (let i = 0; i < 3; i++) {
                await new Promise((resolve) => setImmediate(resolve))
            }
        }
        finally {
            process.off('unhandledRejection', on)
        }
        return [...new Set(got)]
    }

    it('以回調之引數呼叫一次, 回傳undefined(不轉出回調之值), 正常回調無副作用', function() {
        let calls = []
        let r = callUserCb((x) => {
            calls.push(x)
            return 'ret'
        }, { progress: 1 })
        assert.strict.deepEqual(r, undefined)
        assert.strict.deepEqual(calls, [{ progress: 1 }])
    })

    it('回調同步拋錯: 忽略, 不拋出', function() {
        for (let v of [new Error('e'), 'str', 0, null, undefined, { a: 1 }]) {
            let r = callUserCb(() => {
                throw v
            }, 1)
            assert.strict.deepEqual(r, undefined)
        }
    })

    it('回調回傳rejected promise(async函數拋錯、Promise.reject、reject非Error值): 忽略, 不產生unhandledRejection', async function() {
        let got = await collect(async () => {
            callUserCb(async () => {
                throw new Error('a1')
            }, 1)
            callUserCb(() => Promise.reject(new Error('a2')), 1)
            callUserCb(() => Promise.reject('a3'), 1)
            callUserCb(() => Promise.reject(undefined), 1)
        })
        assert.ok(got.length === 0, `unhandledRejection: ${got.join(' | ')}`)
    })

    it('回調回傳之thenable其then拋錯、取then拋錯、then呼叫reject: 忽略, 不拋出, 不產生unhandledRejection', async function() {
        let got = await collect(async () => {
            callUserCb(() => ({
                then: () => {
                    throw new Error('t1')
                },
            }), 1)
            callUserCb(() => ({
                get then() {
                    throw new Error('t2')
                },
            }), 1)
            callUserCb(() => ({
                then: (res, rej) => {
                    rej(new Error('t3'))
                },
            }), 1)
        })
        assert.ok(got.length === 0, `unhandledRejection: ${got.join(' | ')}`)
    })

    it('回調回傳非原生之thenable(如他套件之Promise實作, 自行追蹤未處理之rejection): 呼叫其then並給出處理函數(使其視為已處理)', async function() {
        let seen = []
        let thenable = {
            then: (onOk, onNg) => {
                seen.push([typeof onOk, typeof onNg])
            },
        }
        await collect(async () => {
            assert.strict.deepEqual(callUserCb(() => thenable, 1), undefined)
        })
        assert.strict.deepEqual(seen, [['function', 'function']])
    })

    it('回調回傳resolved之promise或一般值: 不影響(回傳undefined)', async function() {
        let got = await collect(async () => {
            assert.strict.deepEqual(callUserCb(async () => 5, 1), undefined)
            assert.strict.deepEqual(callUserCb(() => Promise.resolve(5), 1), undefined)
            assert.strict.deepEqual(callUserCb(() => 5, 1), undefined)
        })
        assert.ok(got.length === 0)
    })

    it('回調不是函數: 不拋錯(回傳undefined)', function() {
        for (let v of [undefined, null, 5, 'x', {}, []]) {
            assert.strict.deepEqual(callUserCb(v, 1), undefined)
        }
    })

    it('回調為async函數而拒絕者, 其拒絕於callUserCb返回前即被接手(同一同步段內即不再未處理): 以延後讓出數輪後仍無unhandledRejection驗證', async function() {
        let got = await collect(async () => {
            for (let i = 0; i < 50; i++) {
                callUserCb(async () => {
                    throw new Error(`b${i}`)
                }, i)
            }
        })
        assert.ok(got.length === 0, `unhandledRejection: ${got.slice(0, 3).join(' | ')}`)
    })

    describe('原始碼接線', function() {

        //walk, 深度優先走訪
        let walk = (node, visit) => {
            if (node === null || typeof node !== 'object') {
                return
            }
            if (Array.isArray(node)) {
                for (let v of node) {
                    walk(v, visit)
                }
                return
            }
            if (typeof node.type !== 'string') {
                return
            }
            visit(node)
            for (let k of Object.keys(node)) {
                walk(node[k], visit)
            }
        }

        //files, src全部檔(含子資料夾)之原始碼
        let files = fs.readdirSync('./src', { recursive: true }).map((f) => String(f).replace(/\\/g, '/')).filter((f) => /\.mjs$/.test(f))

        //scan, 各檔中: 直接以識別字cbProcess呼叫(`cbProcess(...)`)之次數、經callUserCb之呼叫次數
        let scan = (code) => {
            let ast = parse(code, { ecmaVersion: 'latest', sourceType: 'module' })
            let direct = 0
            let viaHelper = 0
            let wrapped = 0
            walk(ast, (n) => {
                if (n.type !== 'CallExpression') {
                    return
                }
                if (n.callee.type === 'Identifier' && n.callee.name === 'cbProcess') {
                    direct++
                }
                if (n.callee.type === 'Identifier' && n.callee.name === 'callUserCb') {
                    viaHelper++
                    if (n.arguments[0] && n.arguments[0].type === 'Identifier' && n.arguments[0].name === 'cbProcess') {
                        wrapped++
                    }
                }
            })
            return { direct, viaHelper, wrapped }
        }

        it('src內不得直接呼叫cbProcess(皆經callUserCb); 經callUserCb之站點以各檔數釘住(下載與上傳各2協定、同步包裝2)', function() {
            assert.ok(files.length >= 10, 'must scan the source files')
            let actual = {}
            for (let f of files) {
                let r = scan(fs.readFileSync(`./src/${f}`, 'utf8'))
                assert.strict.deepEqual(r.direct, 0, `${f} must not call cbProcess directly`)
                if (r.viaHelper > 0) {
                    actual[f] = r.wrapped
                }
            }
            assert.strict.deepEqual(actual, { 'CoreFTP.mjs': 2, 'CoreSFTP.mjs': 2, 'ftpSyncToLocal.mjs': 1, 'ftpSyncToRemote.mjs': 1 })
        })

        it('掃描器對已知正例有結果(直接呼叫、經callUserCb)', function() {
            assert.strict.deepEqual(scan('function f(cbProcess) { cbProcess(1) }'), { direct: 1, viaHelper: 0, wrapped: 0 })
            assert.strict.deepEqual(scan('function f(cbProcess) { callUserCb(cbProcess, 1) }'), { direct: 0, viaHelper: 1, wrapped: 1 })
            assert.strict.deepEqual(scan('function f(cbProcess) { if (cbProcess) { try { cbProcess(1) } catch (e) {} } }'), { direct: 1, viaHelper: 0, wrapped: 0 })
        })

    })

})
