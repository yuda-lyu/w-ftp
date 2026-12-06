//供api-cb-async-reject測試之子行程: 進度回調(cbProcess)每次皆以非同步方式拒絕(async函數拋錯、回傳rejected promise、回傳其then拋錯之thenable),
//  執行下載、上傳或同步後quit, 自然結束(不呼叫process.exit); 回調之rejection若未被處理, 會成為unhandledRejection(Node預設使行程中止), 子行程印UNHANDLED並以離開碼1結束
import WFtp from '../../src/WFtp.mjs'

let [transportation, port, mode, kind, fdTemp, a, b] = process.argv.slice(2)

process.on('unhandledRejection', (err) => {
    console.log('UNHANDLED:', String(err))
    process.exitCode = 1
})

let ftp = WFtp({
    transportation,
    hostname: '127.0.0.1',
    port: Number(port),
    username: 'u1',
    password: 'p1',
    timeLimit: 20000,
    fdDownloadTemp: fdTemp,
})

let n = 0
let cbs = {
    'async-throw': async () => {
        n++
        throw new Error('cb-async-boom')
    },
    'returns-rejected': () => {
        n++
        return Promise.reject(new Error('cb-async-boom'))
    },
    'thenable-throws': () => {
        n++
        return {
            then: () => {
                throw new Error('cb-async-boom')
            },
        }
    },
    'then-getter-throws': () => {
        n++
        return {
            get then() {
                throw new Error('cb-async-boom')
            },
        }
    },
}
let cb = cbs[kind]

let main = async () => {
    await ftp.conn()
    let r = null
    if (mode === 'download') {
        r = await ftp.download(a, b, cb)
    }
    else if (mode === 'upload') {
        r = await ftp.upload(a, b, cb)
    }
    else if (mode === 'syncToLocal') {
        r = await ftp.syncToLocal(a, b, cb)
        r = r.num
    }
    else {
        r = await ftp.syncToRemote(a, b, cb)
        r = r.num
    }
    console.log(`${mode}:`, r)
    console.log('cb calls more than once:', n > 1)
    await ftp.quit()
    console.log('flow done')
}

main()
    .catch((err) => {
        console.log('flow err:', String(err))
    })
