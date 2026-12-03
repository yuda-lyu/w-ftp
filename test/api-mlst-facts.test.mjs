import assert from 'assert'
import fs from 'fs'
import path from 'path'
import w from 'wsemi'
import { prepareDirs, put, harness, rejected, resolved } from './lib/connTestKit.mjs'


//讀取MLST事實之各站點(真實WFtp經假FTP伺服器): stat、isFile、isFolder、download, 上傳之逐層建資料夾(判斷是否已為資料夾)與覆蓋交換(判斷目標是否為檔案)
//規格(RFC 3659 §7): 事實名稱與type值不分大小寫、位置不拘; 重複而值不同者無法判定
describe('api-mlst-facts', function() {

    let fdBase = './test/_tmp/api-mlst-facts'
    let TL = 8000
    let h = harness()

    afterEach(async function() {
        await h.cleanup()
    })

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    let connect = async (c, opt) => {
        let srv = await h.ftpServer({ fdRoot: c.fdSrv, ...opt })
        let ftp = h.client('FTP', srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp })
        await resolved(ftp.conn(), 'conn')
        return { srv, ftp }
    }

    //t0, modify='20240102030405'之時刻
    let t0 = Date.UTC(2024, 0, 2, 3, 4, 5)

    //mlstAs, MLST改以make(type字樣依實體為File或Dir)之事實回覆, 不存在者回550
    let mlstAs = (fdSrv, make) => ({ cmd, arg, reply }) => {
        if (cmd !== 'MLST') {
            return false
        }
        let fp = path.join(fdSrv, arg)
        if (!fs.existsSync(fp)) {
            reply('550 no such file or directory')
            return true
        }
        let type = fs.statSync(fp).isDirectory() ? 'Dir' : 'File'
        reply(`250-Listing ${arg}\r\n ${make(type)} ${arg}\r\n250 End`)
        return true
    }

    it('stat、isFile、isFolder: 事實名稱大小寫混寫、modify排首位、type排末位皆取得到', async function() {
        let c = prepareDirs(fdBase, 'stat')
        put(c.fdSrv, 'f.txt', 'body')
        fs.mkdirSync(`${c.fdSrv}/d`)
        let { ftp } = await connect(c, { hooks: { CMD: mlstAs(c.fdSrv, (type) => `MODIFY=20240102030405;Size=4;TyPe=${type};`) } })
        let rf = await resolved(ftp.stat('f.txt'), 'stat f')
        let rd = await resolved(ftp.stat('d'), 'stat d')
        assert.strict.deepEqual([rf.isFile, rf.isFolder, Date.parse(rf.mtime)], [true, false, t0])
        assert.strict.deepEqual([rd.isFile, rd.isFolder, Date.parse(rd.mtime)], [false, true, t0])
        assert.strict.deepEqual([await resolved(ftp.isFile('f.txt'), 'isFile'), await resolved(ftp.isFolder('d'), 'isFolder')], [true, true])
    })

    it('stat: 重複而值不同之type與modify視為無法判定(isFile、isFolder皆false, mtime為空字串)', async function() {
        let c = prepareDirs(fdBase, 'dup')
        put(c.fdSrv, 'f.txt', 'body')
        let { ftp } = await connect(c, { hooks: { CMD: mlstAs(c.fdSrv, () => 'type=file;Type=dir;modify=20240102030405;Modify=20250102030405;') } })
        let r = await resolved(ftp.stat('f.txt'), 'stat')
        assert.strict.deepEqual([r.isFile, r.isFolder, r.mtime], [false, false, ''])
        let e = await rejected(ftp.download('f.txt', `${c.fdLocal}/f.txt`), 'download')
        assert.strict.deepEqual(e, 'ftpDownload: fpRemote is not a file')
    })

    it('download: 伺服器以Type=File回覆事實時照常下載', async function() {
        let c = prepareDirs(fdBase, 'download')
        put(c.fdSrv, 'f.txt', 'body')
        let { ftp } = await connect(c, { hooks: { CMD: mlstAs(c.fdSrv, (type) => `Type=${type};Size=4;`) } })
        assert.strict.deepEqual(await resolved(ftp.download('f.txt', `${c.fdLocal}/f.txt`), 'download'), 'ok')
        assert.strict.deepEqual(fs.readFileSync(`${c.fdLocal}/f.txt`, 'utf8'), 'body')
    })

    it('upload至既有資料夾: 伺服器以Type=Dir回覆時視為資料夾, 不送MKD', async function() {
        let c = prepareDirs(fdBase, 'updir')
        fs.mkdirSync(`${c.fdSrv}/d`)
        put(c.fdLocal, 'up.bin', 'new-body')
        let { srv, ftp } = await connect(c, { hooks: { CMD: mlstAs(c.fdSrv, (type) => `Type=${type};`) } })
        assert.strict.deepEqual(await resolved(ftp.upload(`${c.fdLocal}/up.bin`, './d/t.bin'), 'upload'), 'ok')
        assert.strict.deepEqual(fs.readFileSync(`${c.fdSrv}/d/t.bin`, 'utf8'), 'new-body')
        assert.strict.deepEqual(srv.cmds.filter((v) => /^mkd /i.test(v)), [])
    })

    it('upload覆蓋既有檔(伺服器RNTO不覆蓋): 伺服器以Type=File回覆時視為檔案, 以舊檔暫名交換完成', async function() {
        let c = prepareDirs(fdBase, 'swap')
        put(c.fdSrv, 't.bin', 'old-body')
        put(c.fdLocal, 'up.bin', 'new-body')
        let { ftp } = await connect(c, { renameOverwrite: false, hooks: { CMD: mlstAs(c.fdSrv, (type) => `Size=1;TYPE=${type};`) } })
        assert.strict.deepEqual(await resolved(ftp.upload(`${c.fdLocal}/up.bin`, './t.bin'), 'upload'), 'ok')
        assert.strict.deepEqual(fs.readFileSync(`${c.fdSrv}/t.bin`, 'utf8'), 'new-body')
        assert.strict.deepEqual(fs.readdirSync(c.fdSrv), ['t.bin'])
    })

})
