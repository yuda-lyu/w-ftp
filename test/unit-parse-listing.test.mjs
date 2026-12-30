import assert from 'assert/strict'
import parseListing from '../src/parseListing.mjs'
import chkServerName from '../src/chkServerName.mjs'


//FTP列表文字之解析(規則R-LS-02): 支援之格式皆解析, 任一資料列解析不出即整份拒絕, 不把缺列之清單當成完整清單
describe('unit-parse-listing', function() {

    let msgInvalid = 'ftpLs: invalid listing from the server: must not contain lines that can not be parsed'

    //brief, 名稱、是否資料夾、大小
    let brief = (rs) => rs.map((v) => [v.name, v.type === 1, Number(v.size)])
    let parse = (text, isReply) => brief(parseListing(text, isReply))
    let invalid = (text, isReply) => {
        assert.throws(() => parseListing(text, isReply), (e) => e === msgInvalid, JSON.stringify(text).slice(0, 80))
    }

    let row = '-rw-r--r-- 1 u g 12 Jan 01 00:00 a.txt'

    describe('Unix格式', function() {

        for (let mark of ['', '.', '+', '@']) {
            it(`權限欄後為'${mark}'者解析, 檔案與資料夾之名稱與大小正確`, function() {
                assert.deepEqual(parse(`-rw-r--r--${mark} 1 u g 12 Jan 01 00:00 a b  c.txt\r\ndrwxr-xr-x${mark} 2 u g 0 Jul 20  2022 測站`), [['a b  c.txt', false, 12], ['測站', true, 0]])
            })
        }

        it('權限欄後為其他字元者解析不出', function() {
            invalid('-rw-r--r--# 1 u g 12 Jan 01 00:00 a.txt')
            invalid('-rw-r--r--.. 1 u g 12 Jan 01 00:00 a.txt')
        })

        it('名稱含標記字元或看似權限欄者不改動', function() {
            assert.deepEqual(parse('-rw-r--r-- 1 u g 1 Jan 01 00:00 -rw-r--r--+ x.txt'), [['-rw-r--r--+ x.txt', false, 1]])
        })

        it('連結與特殊權限位元', function() {
            assert.deepEqual(parseListing('lrwxrwxrwx. 1 u g 3 Jan 01 00:00 x -> y').map((v) => [v.name, v.type, v.target]), [['x', 2, 'y']])
            assert.deepEqual(parse('-rwsr-Sr-t+ 1 u g 5 Jan 01 00:00 s'), [['s', false, 5]])
        })

        it('裝置檔(大小欄為主次編號)不列入, 不影響其他列', function() {
            assert.deepEqual(parse(`crw-rw-rw- 1 root root 1, 3 Jan 01 00:00 null\r\n${row}\r\nbrw-rw----+ 1 root disk 8, 0 Jan 01 00:00 sda`), [['a.txt', false, 12]])
        })

    })

    describe('DOS格式', function() {

        it('資料夾名以數字起首且含空白者完整保留', function() {
            assert.deepEqual(parse('04-27-00  09:09PM       <DIR>          2026 data\r\n12-31-2025  11:59AM  <DIR>  1 2 3'), [['2026 data', true, 0], ['1 2 3', true, 0]])
        })

        it('一般資料夾、檔案與檔名以數字起首者', function() {
            assert.deepEqual(parse('04-27-00  09:09PM       <DIR>          licensed\r\n04-14-00  03:47PM                  589 2026 readme.htm\r\n04-14-00  03:47PM                  7 readme.htm'), [['licensed', true, 0], ['2026 readme.htm', false, 589], ['readme.htm', false, 7]])
        })

    })

    describe('非資料列', function() {

        it('空列、總計列、`.`與`..`、STAT回覆之首末列皆不算', function() {
            assert.deepEqual(parse(`\r\ntotal 12\r\n${row}\r\n\r\n`), [['a.txt', false, 12]])
            assert.deepEqual(parse(`總計 4.0K\n${row}\n`), [['a.txt', false, 12]])
            assert.deepEqual(parse(`drwxr-xr-x 2 u g 0 Jan 01 00:00 .\r\ndrwxr-xr-x. 2 u g 0 Jan 01 00:00 ..\r\n${row}\r\n04-27-00  09:09PM  <DIR>  .\r\n04-27-00  09:09PM  <DIR>  ..`), [['a.txt', false, 12]])
            assert.deepEqual(parse(`211-Status of .:\r\n ${row}\r\n211 End`, true), [['a.txt', false, 12]])
            assert.deepEqual(parse(`213-Status follows:\r\n213-${row}\r\n213 End`, true), [['a.txt', false, 12]])
            for (let text of ['', '\r\n', 'total 0\r\n', 'total 0']) {
                assert.deepEqual(parse(text), [])
            }
            assert.deepEqual(parse('211-Status of .:\r\n211 End', true), [])
            assert.deepEqual(parse('212 no files', true), [])
        })

        it('狀態列只限STAT回覆之首末列: 於清單中間或於LIST之清單者為解析不出', function() {
            invalid(`211-Status of .:\r\n ${row}\r\n 211 x\r\n211 End`, true)
            invalid(`211-Status of .:\r\n211-note\r\n ${row}\r\n211 End`, true)
            invalid('211 End')
            invalid('211-Status of .:')
        })

        it('檔名看似總計列或以點起首者仍為資料列', function() {
            assert.deepEqual(parse('-rw-r--r-- 1 u g 1 Jan 01 00:00 total 5\r\n-rw-r--r-- 1 u g 2 Jan 01 00:00 .hidden\r\n-rw-r--r-- 1 u g 3 Jan 01 00:00 ..x'), [['total 5', false, 1], ['.hidden', false, 2], ['..x', false, 3]])
            invalid('total abc')
            invalid('xtotal 5')
        })

    })

    describe('解析不出', function() {

        for (let [name, bad] of [
            ['EPLF', '+i8388621.48594,m825718503,r,s280,\ta.txt'],
            ['MLSD', 'type=file;size=1;modify=20240101000000; a.txt'],
            ['缺欄位', 'drwxr-xr-x   folder'],
            ['說明文字', 'some text'],
            ['只有`.`', '.'],
        ]) {
            it(`${name}: 不論位於何處皆整份拒絕, 訊息固定`, function() {
                invalid(bad)
                invalid(`${row}\r\n${bad}`)
                invalid(`${bad}\r\n${row}`)
                invalid(`211-Status of .:\r\n ${row}\r\n ${bad}\r\n211 End`, true)
            })
        }

    })

    describe('同一資料夾之同名', function() {

        it('逐字相同之列為同一項目, 只留一筆; 內容不同者皆保留', function() {
            assert.deepEqual(parse(`${row}\r\n${row}`), [['a.txt', false, 12]])
            assert.deepEqual(parse(`${row}\r\n${row} `), [['a.txt', false, 12], ['a.txt', false, 12]])
            assert.deepEqual(parse(`${row}\r\n${row.replace('12', '13')}`), [['a.txt', false, 12], ['a.txt', false, 13]])
        })

        it('hasSameName: 名稱逐字相同才算', function() {
            let has = (...names) => chkServerName.hasSameName(names.map((name) => ({ name })))
            assert.deepEqual([has(), has('a'), has('a', 'A'), has('a', 'b', 'a'), has('a', 'a ')], [false, false, false, true, false])
        })

    })

})
