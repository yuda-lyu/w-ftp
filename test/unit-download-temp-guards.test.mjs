import fs from 'fs'
import path from 'path'
import assert from 'assert'
import { parse } from 'acorn'
import w from 'wsemi'
import downloadViaTemp from '../src/downloadViaTemp.mjs'
import { genBytes, listDir, recorder, deadPid } from './lib/dlTestKit.mjs'


//下載暫存區殘留清理之行程判定與改名占用重試之接線(排程第951項FT6、FT7, 規則R-DL-05、R-DL-06)
//規格: 行程存活判定經wsemi isPidAlive(不自寫process.kill), 其前以iseint(1～2147483647)擋無效行程id, 無效者視為存在而保留檔案
//  (isPidAlive對無效pid回傳false, 直接交給它會把檔名帶超大數字之殘檔當成已死而刪除); 改名遇占用之有界重試經wsemi pmRetry(不自寫迴圈), 行為(次數、間隔、事件)不變, 見unit-download-via-temp之假時鐘案
describe('unit-download-temp-guards', function() {

    let fdBase = './test/_tmp/unit-download-temp-guards'
    let fdTemp = ''
    let nSeq = 0
    let buf = genBytes(321, 3)

    before(function() {
        w.fsDeleteFolder(fdBase)
        w.fsCreateFolder(`${fdBase}/out`)
    })

    beforeEach(function() {
        nSeq++
        fdTemp = `${fdBase}/temp-${nSeq}`
        w.fsCleanFolder(fdTemp)
    })

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    //run, 以替身傳輸呼叫downloadViaTemp(觸發暫存區之殘留清理)
    let run = async (name, optCall) => {
        let fp = `${fdBase}/out/${name}.bin`
        await downloadViaTemp({
            fpLocal: fp,
            fileSize: buf.length,
            timeLimit: 5000,
            fdTempInst: path.resolve(fdTemp),
            optCall,
            transfer: async (fpTemp) => {
                await fs.promises.writeFile(fpTemp, buf)
            },
        })
    }

    //mk, 於暫存區建立逾100小時之殘檔
    let mk = (name) => {
        let fp = `${fdTemp}/${name}`
        fs.writeFileSync(fp, name, 'utf8')
        let t = new Date(Date.now() - 100 * 3600 * 1000)
        fs.utimesSync(fp, t, t)
    }

    describe('殘留清理之行程id判定(FT6)', function() {

        it('檔名之行程id為無效值(0、超過2147483647、超長數字、全零): 視為存在而保留; 已不存在之行程之殘檔照常清除', async function() {
            //規格: 無法判定為已死者保留(取不清除之安全側); 行程id須為1～2147483647之整數才交給存活判定
            let pidDead = deadPid()
            let keeps = ['0', '00000', '2147483648', '4294967297', '99999999999999999999'].map((p) => `k.bin.${p}.AbCdEfGh.part`)
            let gone = `g.bin.${pidDead}.AbCdEfGh.part`
            for (let nm of [...keeps, gone]) {
                mk(nm)
            }
            let rec = recorder()
            await run('s1', { onTrace: rec.onTrace })
            assert.strict.deepEqual(rec.evs[0], { type: 'sweep', removed: 1 })
            assert.strict.deepEqual(listDir(fdTemp), [...keeps].sort())
        })

        it('檔名之行程id為有效範圍之上界2147483647(無此行程)者視為已死而清除; Windows並驗下界1(Windows無pid 1, posix之pid 1為init故不驗)', async function() {
            //規格: 行程id為1～2147483647之整數才交給存活判定(上下界皆含); 上界之id於各平台皆無對應行程(kill回ESRCH)
            let gone = ['max.bin.2147483647.AbCdEfGh.part']
            if (process.platform === 'win32') {
                gone.push('min.bin.1.AbCdEfGh.part')
            }
            for (let nm of gone) {
                mk(nm)
            }
            let rec = recorder()
            await run('s3', { onTrace: rec.onTrace })
            assert.strict.deepEqual(rec.evs[0], { type: 'sweep', removed: gone.length })
            assert.strict.deepEqual(listDir(fdTemp), [])
        })

        it('檔名之行程id為本行程(存活)者保留(護欄案, 改前改後皆通過)', async function() {
            let nm = `own.bin.${process.pid}.AbCdEfGh.part`
            mk(nm)
            let rec = recorder()
            await run('s2', { onTrace: rec.onTrace })
            assert.strict.deepEqual(rec.evs[0], { type: 'sweep', removed: 0 })
            assert.strict.deepEqual(listDir(fdTemp), [nm])
        })

    })

    describe('原始碼接線(FT6、FT7)', function() {

        //parseSrc, 解析src/downloadViaTemp.mjs
        let code = fs.readFileSync('./src/downloadViaTemp.mjs', 'utf8')
        let ast = parse(code, { ecmaVersion: 'latest', sourceType: 'module', ranges: true })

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

        let fnOf = (name) => ast.body.find((v) => v.type === 'FunctionDeclaration' && v.id.name === name)
        let imports = ast.body.filter((v) => v.type === 'ImportDeclaration').map((v) => v.source.value)

        it('process.kill不在src內(行程存活判定交wsemi isPidAlive); isAlive經iseint擋無效id後呼叫isPidAlive', function() {
            assert.ok(imports.includes('wsemi/src/isPidAlive.mjs'), 'must import isPidAlive')
            assert.ok(imports.includes('wsemi/src/iseint.mjs'), 'must import iseint')
            let kills = []
            walk(ast, (n) => {
                if (n.type === 'MemberExpression' && n.object.type === 'Identifier' && n.object.name === 'process' && !n.computed && n.property.name === 'kill') {
                    kills.push(n.start)
                }
            })
            assert.strict.deepEqual(kills, [], 'process.kill must not be used')
            let fn = fnOf('isAlive')
            assert.ok(fn, 'isAlive must exist')
            let calls = []
            walk(fn.body, (n) => {
                if (n.type === 'CallExpression' && n.callee.type === 'Identifier') {
                    calls.push(n.callee.name)
                }
            })
            assert.strict.deepEqual(calls, ['iseint', 'isPidAlive'], 'isAlive must check the id with iseint, then ask isPidAlive')
        })

        it('renameRetry經wsemi pmRetry(無手寫迴圈), 次數、間隔與占用碼判定交其選項', function() {
            assert.ok(imports.includes('wsemi/src/pmRetry.mjs'), 'must import pmRetry')
            let fn = fnOf('renameRetry')
            assert.ok(fn, 'renameRetry must exist')
            let loops = 0
            let retries = 0
            let keys = []
            walk(fn.body, (n) => {
                if (n.type === 'ForStatement' || n.type === 'WhileStatement' || n.type === 'DoWhileStatement' || n.type === 'ForOfStatement') {
                    loops++
                }
                if (n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'pmRetry') {
                    retries++
                    let o = n.arguments[1]
                    if (o && o.type === 'ObjectExpression') {
                        keys = o.properties.map((p) => p.key.name)
                    }
                }
            })
            assert.strict.deepEqual(loops, 0, 'renameRetry must not hand-roll a retry loop')
            assert.strict.deepEqual(retries, 1)
            assert.strict.deepEqual(keys, ['maxAttempts', 'delayMs', 'shouldRetry', 'onRetry'])
        })

    })

})
