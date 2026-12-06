import fs from 'fs'
import path from 'path'
import assert from 'assert'
import { parse } from 'acorn'
import w from 'wsemi'
import ftpTreeFilesInLocalAndRemote, { rel2remote } from '../src/ftpTreeFilesInLocalAndRemote.mjs'


//本機相對路徑轉遠端路徑之分隔字元(排程第951項FT18, 規則R-LV-02)
//規格: 只在路徑分隔字元為反斜線之平台(Windows)才把反斜線換成'/'; posix之本機檔名可含反斜線(合法檔名字元), 須原樣保留,
//  否則被當成資料夾層級而與遠端同名檔比對不上(重複上傳, 並在遠端建立不存在之資料夾)
describe('unit-local-rpath', function() {

    let fdBase = './test/_tmp/unit-local-rpath'
    let ftpLsEmpty = async () => []

    before(function() {
        w.fsDeleteFolder(fdBase)
    })

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    describe('rel2remote(分隔字元以參數注入, 各平台皆可驗)', function() {

        it('分隔字元為反斜線(Windows): 全部反斜線換成斜線', function() {
            assert.strict.deepEqual(rel2remote('\\a\\b.txt', '\\'), '/a/b.txt')
            assert.strict.deepEqual(rel2remote('\\x', '\\'), '/x')
            assert.strict.deepEqual(rel2remote('', '\\'), '')
        })

        it('分隔字元為斜線(posix): 原樣保留(檔名之反斜線不是分隔字元)', function() {
            assert.strict.deepEqual(rel2remote('/a/b\\c.txt', '/'), '/a/b\\c.txt')
            assert.strict.deepEqual(rel2remote('/a\\b/c.txt', '/'), '/a\\b/c.txt')
        })

        it('未給分隔字元: 取執行平台之path.sep', function() {
            assert.strict.deepEqual(rel2remote('\\a\\b', undefined), path.sep === '\\' ? '/a/b' : '\\a\\b')
        })

    })

    describe('ftpTreeFilesInLocalAndRemote之本機端相對路徑', function() {

        it('多層資料夾之檔案: rpath皆以斜線分隔(各平台一致)', async function() {
            let fd = `${fdBase}/nested`
            w.fsCleanFolder(`${fd}/m/n`)
            fs.writeFileSync(`${fd}/u1.txt`, 'u1', 'utf8')
            fs.writeFileSync(`${fd}/m/n/u3.txt`, 'u3-333', 'utf8')
            let r = await ftpTreeFilesInLocalAndRemote('.', fd, { ftpLs: ftpLsEmpty, toRemote: true })
            assert.strict.deepEqual(r.fsLocal.map((v) => v.rpath).sort(), ['./m/n/u3.txt', './u1.txt'])
        })

        it('posix: 本機檔名含反斜線者rpath原樣保留反斜線, 不被當成資料夾層級(Windows不允許此檔名, 略過)', async function() {
            if (process.platform === 'win32') {
                this.skip()
            }
            let fd = `${fdBase}/backslash`
            w.fsCleanFolder(fd)
            fs.writeFileSync(`${fd}/a\\b.txt`, 'x', 'utf8')
            let r = await ftpTreeFilesInLocalAndRemote('.', fd, { ftpLs: ftpLsEmpty, toRemote: true })
            assert.strict.deepEqual(r.fsLocal.map((v) => v.rpath), ['./a\\b.txt'])
        })

    })

    describe('原始碼接線', function() {

        it('反斜線換斜線之正規式只存在於rel2remote, cvrp經它轉換', function() {
            let code = fs.readFileSync('./src/ftpTreeFilesInLocalAndRemote.mjs', 'utf8')
            let ast = parse(code, { ecmaVersion: 'latest', sourceType: 'module' })
            let walk = (node, visit, stack = []) => {
                if (node === null || typeof node !== 'object') {
                    return
                }
                if (Array.isArray(node)) {
                    for (let v of node) {
                        walk(v, visit, stack)
                    }
                    return
                }
                if (typeof node.type !== 'string') {
                    return
                }
                visit(node, stack)
                let next = node.type === 'FunctionDeclaration' ? [...stack, node.id.name] : (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' ? [...stack, node.id.name] : stack)
                for (let k of Object.keys(node)) {
                    walk(node[k], visit, next)
                }
            }
            let regexes = []
            let calls = []
            walk(ast, (n, stack) => {
                if (n.type === 'Literal' && n.regex !== undefined && n.regex.pattern === '\\\\') {
                    regexes.push(stack.join('>'))
                }
                if (n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'rel2remote') {
                    calls.push(stack.join('>'))
                }
            })
            assert.strict.deepEqual(regexes, ['rel2remote'], 'the backslash replacement must live only in rel2remote')
            assert.strict.deepEqual(calls.length, 1)
            assert.ok(calls[0].endsWith('cvrp'), `rel2remote must be called from cvrp: ${calls}`)
        })

    })

})
