import fs from 'fs'
import assert from 'assert/strict'
import { parse } from 'acorn'
import ftpTreeFolder from '../src/ftpTreeFolder.mjs'
import ftpSyncToLocal from '../src/ftpSyncToLocal.mjs'
import w from 'wsemi'


//同步之檔案數多時(規則R-LV-03): 逐檔處理內不得掃描或複製整個清單(耗時隨檔案數平方增加), 結果與其次序不變
describe('unit-sync-scale', function() {

    let fdBase = './test/_tmp/unit-sync-scale'

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    //scans, 原始碼內傳給pmSeries之函數本體中, 對整個清單掃描或複製之呼叫(find、filter等與concat、陣列展開)
    let names = ['find', 'findIndex', 'findLast', 'filter', 'some', 'every', 'includes', 'indexOf', 'concat', 'map', 'forEach', 'each']
    let scans = (code) => {
        let rs = []
        let walk = (node, inside) => {
            if (node === null || typeof node !== 'object') {
                return
            }
            if (Array.isArray(node)) {
                node.forEach((v) => walk(v, inside))
                return
            }
            if (typeof node.type !== 'string') {
                return
            }
            let callee = node.type === 'CallExpression' ? node.callee : null
            let name = callee === null ? '' : (callee.type === 'MemberExpression' ? callee.property.name : callee.name)
            if (inside && names.includes(name)) {
                rs.push(name)
            }
            if (inside && node.type === 'ArrayExpression' && node.elements.some((v) => v !== null && v.type === 'SpreadElement')) {
                rs.push('spread')
            }
            for (let k of Object.keys(node)) {
                walk(node[k], inside || (name === 'pmSeries' && k === 'arguments'))
            }
        }
        walk(parse(code, { ecmaVersion: 'latest', sourceType: 'module' }).body, false)
        return rs
    }

    it('逐檔處理內不掃描或複製整個清單(掃描器先以正例自測)', function() {
        assert.deepEqual(scans(`
            let a = items.map((v) => v)
            await pmSeries(fs, async (f) => {
                let x = find(all, { path: f.path })
                let y = all.find((v) => v.path === f.path)
                rs = rs.concat(await tree(f))
                rs = [...rs, f]
                rs.push({ ...f, a: get(f, 'a') })
            })
        `), ['find', 'find', 'concat', 'spread'])
        for (let f of ['ftpSyncToLocal.mjs', 'ftpSyncToRemote.mjs', 'ftpTreeFolder.mjs']) {
            let code = fs.readFileSync(`./src/${f}`, 'utf8')
            assert.ok(code.includes('pmSeries('), `前提: ${f}須以pmSeries逐檔處理`)
            assert.deepEqual(scans(code), [], f)
        }
    })

    it('ftpTreeFolder: 各層依走訪次序列出(資料夾之後即其內容), 層數與路徑正確', async function() {
        let kp = {
            '.': [['b.txt'], ['d1', true], ['a.txt'], ['d2', true]],
            './d1': [['x', true], ['1.txt']],
            './d1/x': [['deep.txt']],
            './d2': [['2.txt'], ['e', true]],
            './d2/e': [],
        }
        let ftpLs = async (fd) => kp[fd].map(([name, isFolder = false]) => ({ name, isFolder, mark: `${fd}|${name}` }))
        let brief = (rs) => rs.map((v) => `${v.level} ${v.rpath}${v.isFolder ? '/' : ''} ${v.name} ${v.mark}`)
        let all = [
            '1 ./b.txt b.txt .|b.txt', '1 ./d1/ d1 .|d1', '2 ./d1/x/ x ./d1|x', '3 ./d1/x/deep.txt deep.txt ./d1/x|deep.txt', '2 ./d1/1.txt 1.txt ./d1|1.txt',
            '1 ./a.txt a.txt .|a.txt', '1 ./d2/ d2 .|d2', '2 ./d2/2.txt 2.txt ./d2|2.txt', '2 ./d2/e/ e ./d2|e',
        ]
        let opt = { checkName: () => {} }
        assert.deepEqual(brief(await ftpTreeFolder('.', ftpLs, opt)), all)
        assert.deepEqual(brief(await ftpTreeFolder('.', ftpLs, { ...opt, levelLimit: 2 })), all.filter((v) => !v.startsWith('3')))
        assert.deepEqual(brief(await ftpTreeFolder('.', ftpLs, { ...opt, levelLimit: 1 })), all.filter((v) => v.startsWith('1')))
    })

    it('ftpTreeFolder: checkName得到名稱與其所在之資料夾, 於使用該層任一名稱之前全部檢查', async function() {
        let kp = { '.': ['d', 'a.txt'], './d': ['1.txt', '2.txt'] }
        let evs = []
        let ftpLs = async (fd) => {
            evs.push(`ls ${fd}`)
            return kp[fd].map((name) => ({ name, isFolder: name === 'd' }))
        }
        await ftpTreeFolder('.', ftpLs, { checkName: (name, fd) => evs.push(`${fd}/${name}`) })
        assert.deepEqual(evs, ['ls .', './d', './a.txt', 'ls ./d', './d/1.txt', './d/2.txt'])
    })

    it('ftpSyncToLocal: 只下載本機沒有或大小不同者, 結果次序同列舉; 本機較多之檔不影響', async function() {
        let fd = `${fdBase}/local`
        w.fsCreateFolder(`${fd}/d`)
        for (let [p, n] of [['same.txt', 3], ['diff.txt', 1], ['only-local.txt', 9], ['d/same.txt', 4], ['d/diff.txt', 2]]) {
            fs.writeFileSync(`${fd}/${p}`, 'x'.repeat(n))
        }
        let f = (name, size) => ({ name, size, isFolder: false })
        let kp = { '.': [f('new.txt', 3), f('same.txt', 3), { name: 'd', isFolder: true }, f('diff.txt', 3)], './d': [f('diff.txt', 4), f('same.txt', 4), f('new.txt', 4)] }
        let run = async (opt) => {
            let got = []
            let ftpDownload = async (fpRemote) => {
                got.push(fpRemote)
            }
            let r = await ftpSyncToLocal('.', fd, null, { ftpLs: async (p) => kp[p], ftpDownload, ...opt })
            assert.deepEqual([r.num, r.files.map((v) => v.path)], [got.length, got])
            return r.files.map((v) => `${v.path} ${v.reason}`)
        }
        assert.deepEqual(await run({}), [
            './new.txt no local file',
            './d/diff.txt size[2] of local file != size[4] of remote file',
            './d/new.txt no local file',
            './diff.txt size[1] of local file != size[3] of remote file',
        ])
        assert.deepEqual((await run({ forceOverwriteWhenSync: true })).length, 6)
    })

})
