//供api-local-path-at-call測試之子行程: 於甲夾呼叫一個操作後立即切換至乙夾(其內有同名項目), 驗證相對之本機路徑以呼叫當時之工作目錄為準; 切換工作目錄限於本行程
//用法: node clientChdir.mjs <JSON>, JSON為{ transportation, port, fdA, fdB, abs, inst, op }; abs為true時本機路徑改以絕對路徑給予, inst為true時下載暫存區給於建立實例時而非單次呼叫; 最後一行印出結果之JSON
import path from 'path'
import WFtp from '../../src/WFtp.mjs'

let { transportation, port, fdA, fdB, abs, inst, op } = JSON.parse(process.argv[2])

process.chdir(fdA)

//lp, 本機路徑: 相對路徑, 或於甲夾時轉成之絕對路徑
let lp = (p) => abs ? path.resolve(p) : p

let optTemp = { fdDownloadTemp: lp('./tmpdl') }
let ftp = WFtp({
    transportation,
    hostname: '127.0.0.1',
    port,
    username: 'u1',
    password: 'p1',
    timeLimit: 10000,
    ...(inst ? optTemp : {}),
})

//fpLocalCb, 進度回調所得之fpLocal
let fpLocalCb = ''
let cb = (m) => {
    fpLocalCb = m.fpLocal
}

let optDl = inst ? {} : optTemp
let calls = {
    download: () => ftp.download('./a.txt', lp('./out/a.txt'), cb, optDl),
    upload: () => ftp.upload(lp('./up.txt'), './up.txt', cb),
    syncToLocal: () => ftp.syncToLocal('./tree', lp('./sync'), cb, optDl),
    syncToRemote: () => ftp.syncToRemote(lp('./src'), './dst', cb),
}

let main = async () => {
    await ftp.conn()
    let p = calls[op]()
    process.chdir(fdB)
    let r = await p.then((v) => typeof v === 'string' ? v : v.num, (err) => `rejected: ${String(err)}`)
    await ftp.quit()
    console.log(JSON.stringify({ r, fpLocalCb }))
}

main()
