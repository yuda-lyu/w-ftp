import assert from 'assert'
import parseMlst from '../src/parseMlst.mjs'


//MLST回覆之事實解析(RFC 3659 §7): 資料列為'SP [facts] SP pathname', facts為'名稱=值;'之串列; 名稱不分大小寫、type之值不分大小寫;
//  type、modify可在任一位置; 缺者為''; 同名事實重複而值相同者取該值、值不同者無法判定(''; 使用者2026-12-03第846項, 主控裁示採甲);
//  pathname與狀態列不得當作事實
describe('unit-parse-mlst', function() {

    //reply, 組成jsftp回傳之多行回覆文字
    let reply = (...entries) => ['250-Listing x', ...entries, '250 End'].join('\n')

    let none = { type: '', modify: '' }
    let both = { type: 'file', modify: '20240102030405' }

    let cases = [
        ['一般順序', reply(' type=file;modify=20240102030405;size=1; x'), both],
        ['名稱與type值之大小寫混寫', reply(' TYPE=File;MoDiFy=20240102030405.5; x'), { type: 'file', modify: '20240102030405.5' }],
        ['modify排首位', reply(' modify=20240102030405;type=file; x'), both],
        ['type排首位而modify排末位', reply(' type=dir;size=3;perm=r;modify=20240102030405; x'), { type: 'dir', modify: '20240102030405' }],
        ['type排末位', reply(' modify=20240102030405;Type=DIR; x'), { type: 'dir', modify: '20240102030405' }],
        ['重複而值相同(type值不分大小寫)', reply(' type=file;Type=FILE;modify=20240102030405;Modify=20240102030405; x'), both],
        ['重複而值不同: 兩者皆無法判定', reply(' type=file;type=dir;modify=20240102030405;Modify=20250102030405; x'), none],
        ['只type重複而值不同, modify照取', reply(' type=file;modify=20240102030405;Type=dir; x'), { type: '', modify: '20240102030405' }],
        ['缺type', reply(' modify=20240102030405; x'), { type: '', modify: '20240102030405' }],
        ['缺modify', reply(' type=file;size=3; x'), { type: 'file', modify: '' }],
        ['兩者皆缺', reply(' size=3; x'), none],
        ['無任何事實(兩個空白), 路徑含類似事實之字樣', reply('  type=dir; modify=20240102030405;'), none],
        ['路徑含類似事實之字樣', reply(' size=3; x;type=dir;modify=20240102030405;'), none],
        ['路徑含分號加空白與類似事實之字樣', reply(' size=3; x;type=dir; y'), none],
        ['首列(狀態列)之路徑含類似事實之字樣', '250-Listing /a;type=dir;modify=20000101000000;\n type=file;modify=20240102030405; /a\n250 End', both],
        ['值含空白(作業系統相依之type值)', reply(' type=OS.unix=slink:my link;modify=20240102030405; x'), { type: 'os.unix=slink:my link', modify: '20240102030405' }],
        ['資料列無前導空白(寬容)', reply('type=file;modify=20240102030405; x'), both],
        ['資料列各帶回覆碼前綴(寬容)', reply('250- type=file;modify=20240102030405; x'), both],
        ['以CRLF分行', '250-Listing x\r\n type=file;modify=20240102030405; x\r\n250 End', both],
        ['單行回覆', '250 End', none],
        ['空字串', '', none],
        ['非字串', undefined, none],
    ]

    for (let [label, text, expect] of cases) {
        it(label, function() {
            assert.strict.deepEqual(parseMlst(text), expect)
        })
    }

})
