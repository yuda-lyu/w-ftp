# w-ftp
A tool for FTP(FTP, SFTP).

![language](https://img.shields.io/badge/language-JavaScript-orange.svg) 
[![npm version](http://img.shields.io/npm/v/w-ftp.svg?style=flat)](https://npmjs.org/package/w-ftp) 
[![license](https://img.shields.io/npm/l/w-ftp.svg?style=flat)](https://npmjs.org/package/w-ftp) 
[![npm download](https://img.shields.io/npm/dt/w-ftp.svg)](https://npmjs.org/package/w-ftp) 
[![npm download](https://img.shields.io/npm/dm/w-ftp.svg)](https://npmjs.org/package/w-ftp) 
[![jsdelivr download](https://img.shields.io/jsdelivr/npm/hm/w-ftp.svg)](https://www.jsdelivr.com/package/npm/w-ftp)

## 定位
FTP與SFTP之連線、列舉、上下傳與資料夾同步工具

## 何時用 / 不適用
- 適用:以同一介面操作 FTP 或 SFTP 伺服器(列舉、查詢、建立資料夾、上傳、下載)
- 適用:把遠端資料夾同步到本機(`syncToLocal`),或本機同步到遠端(`syncToRemote`);只下載或上傳缺少與大小不同之檔,不刪除對側多出之檔
- 不適用:架設 FTP 伺服器(本套件只做用戶端)
- 不適用:要刪除或更名遠端檔案、以私鑰登入 SFTP,或以 FTPS 加密連線者
- 不適用:HTTP 下載檔案請用 `w-dwload-file`
- 不適用:下載 FTP 檔案並依增刪改接續處理請用 `w-dwdata-ftp`

## API 一覽
<!-- wpt:api:start files=WFtp.mjs -->

| 名稱 | 參數 | 說明 |
| --- | --- | --- |
| WFtp | [opt], [opt.transportation], [opt.hostname], [opt.port], [opt.username], [opt.password], [opt.hostFingerprint], [opt.timeLimit], [opt.fdDownloadTemp] | 操作FTP，包含連線、下載、資料夾內檔案同步下載、上傳、資料夾內檔案同步上傳等功能 |

<!-- wpt:api:end -->

## Download behavior
`download` and `syncToLocal` (FTP and SFTP) never leave a partial file at the target:

* **Temp folder first.** Each file is written to the download temp folder as `<name>.<pid>.<random>.part` and moved to the target only after the transfer ended successfully **and** the local size equals the remote size. If anything fails (connection lost, timeout, size mismatch, the file cannot be moved) the temp file is removed, the promise rejects and the existing target file is left untouched (it is no longer deleted before the download). For FTP the remote size is taken from the `SIZE` command; if the server cannot report it (or its reply is not a non-negative integer), the download is rejected because completeness cannot be verified.
* **`fdDownloadTemp`** selects the temp folder: `WFtp({ fdDownloadTemp })` for the instance, `download(..., { fdDownloadTemp })` or `syncToLocal(..., { fdDownloadTemp })` for a single call (the single call wins). The default is `./_wftpDownloadTemp`, resolved against the cwd when the instance is created and created on first use. It is a **write target** (temp files are created in it and stale ones removed from it), so a value that is given but invalid (not a string, an empty string, a string containing `NUL`, a getter that throws) is **rejected** instead of silently replaced by the default: `WFtp(...)` throws `invalid opt.fdDownloadTemp: must be a non-empty string` (or `... must not contain a NUL character`), `download` and `syncToLocal` reject with `ftpDownload: ...` or `ftpSyncToLocal: ...` of the same text, before any local folder is created and before anything is sent to the server. `undefined` and `null` mean "not given". Put it on the same disk as the targets (the move is then one rename; across disks the file is copied next to the target first); do not put it inside the folder given to `syncToLocal`.
* **Move retry.** If renaming onto the target fails with `EPERM`, `EBUSY` or `EACCES` (e.g. antivirus scanning on Windows) it is retried up to 5 attempts in total; after that the temp file is removed and the promise rejects.
* **Crash residue.** Files in the temp folder that follow the naming above, were not updated for 24 hours, and belong to a process that no longer exists are removed (at most once an hour per folder per process).
* **`timeLimit`** (default `60000` ms) now also limits SFTP downloads. It is counted per file from the start of the transfer (the query of the remote file information is limited by the same value), so large files need a larger `timeLimit` (`0` and negative values are treated as unset and use the default). On timeout the promise rejects with `ftpDownload timeout[<timeLimit>]`, the temp file name is removed and the connection used by the download is destroyed (FTP also closes the data connection; for SFTP this is what stops the transfer). The next operation reconnects, so the same instance can retry right away.
* **SFTP transfer.** The remote file is read with parallel SFTP read requests (at most 64 blocks of 32 KiB at a time) and written to the temp file in order. A file that gets shorter during the transfer is rejected as soon as its end is reached, with `ftpDownload: downloaded size[<n>] does not match remote size[<n>], fpLocal is not changed`; one that grows while it is being read is downloaded up to the size it had when it was opened. A size that differs between the query before the download and the opening of the file is rejected with the same message. A `fpRemote` that is a symbolic link to a file is downloaded, in line with `isFile`.
* **SFTP `syncToLocal`** now forwards its 4th argument like FTP does, so `levelLimit`, `forceOverwriteWhenSync`, `fdDownloadTemp` and `onTrace` take effect. `syncToLocal` still stops at the first file that fails.
* **Progress callback.** The `cbProcess` function of `download` and `syncToLocal` receives `{ progress, name, fpRemote, fpLocal }`; an error it throws, or a rejected promise it returns (an `async` callback that throws), is ignored (as for uploads) and neither stops the transfer nor aborts the process. A promise it returns is not waited for, so it may call the same instance and `await` the result; on FTP such a call runs after the current operation has ended (see *Calls at the same time* under *Connection behavior*).
* **`fpLocal`** of `download` must be a non-empty string without `NUL`; otherwise the call rejects (`ftpDownload: invalid fpLocal: must be a non-empty string` or `... must not contain a NUL character`) before any local folder is created and before anything is sent to the server. On Windows its file name must also be one that can be saved as it is: a trailing dot or space, a reserved device name (also with an extension, such as `nul.txt`) and the characters `<`, `>`, `:`, `"`, `|`, `?`, `*` and `U+0001`–`U+001F` are rejected with `ftpDownload: invalid fpLocal: must end with a file name that can be saved on Windows`. The source of an `upload` is not restricted this way.
* **Slow local disk.** An FTP download stops reading from the server while the local file cannot take more data, so the data waiting in memory does not grow with the size of the file.
* **`onTrace`** (single call option of `download` and `syncToLocal`) receives frozen events `{ type, ... }` (`sweep`, `temp`, `timeout`, `transfer`, `verify`, `retry`, `move`, `hostKey`, `reconnect`; see the JSDoc of `download`) for diagnostics and event-driven tests; errors it throws are ignored.

## Upload behavior
`upload` and `syncToRemote` (FTP and SFTP) never leave a partial file at the target and never destroy the old remote file before the new one is complete:

* **Temporary name first.** Each file is written next to the remote target as `<name>.<pid>.<random>.part` and renamed to the target only after the transfer ended successfully **and** the size of that remote file equals the local size (the local file must not change during the upload). If anything fails (connection lost, server error, timeout, size mismatch, rename refused) the temporary file is deleted (best effort; if it cannot be deleted the rejection message ends with `, can not remove the remote temporary file`) and the existing remote file is left untouched. FTP verifies with `SIZE`, SFTP with the size in the `STAT` attributes; if the server cannot report it, the upload is rejected. FTP first sets binary mode with `TYPE I`, and if the server refuses it nothing is sent (`ftpUpload: transfer failed (<code>), fpRemote is not changed`). A `fpRemote` whose last segment is empty, `.` or `..` is rejected before connecting.
* **Renaming over the old file.** SFTP uses the `posix-rename@openssh.com` extension (atomic overwrite) and falls back to a plain rename; FTP uses `RNFR`/`RNTO`. If the server's rename does not overwrite an existing file (some FTP servers, SFTP servers without the extension), the old file is first renamed to `<name>.<pid>.<random>.old`, the new file is renamed to the target and the old one is deleted. **This fallback is not atomic** (the target is missing between the two renames). If it fails midway the old file is renamed back only when the target is confirmed absent, and the renamed old file is deleted only when the new file is confirmed to be in place (this upload's `.part` file no longer exists and the target has the uploaded size); whenever that cannot be confirmed the old file is kept under its temporary name and the rejection says so (`..., the old file of fpRemote is kept under a temporary name in the same folder`, or `may be kept`). "Confirmed absent" means: SFTP `STAT` answers `SSH_FX_NO_SUCH_FILE`; FTP `SIZE` answers 550 and neither that reply nor the `MLST` one reads as a refusal (denied, not permitted, not allowed in ASCII mode, in use, ... in English or Chinese).
* **Server permissions.** The server must allow renaming and deleting. A refused rename rejects with `ftpUpload: can not rename the temporary file to fpRemote (<code>), fpRemote is not changed`; if the new file is in place but the renamed old file cannot be deleted it rejects with `ftpUpload: fpRemote is updated, but can not remove the old file kept under a temporary name in the same folder (<code>)`. Messages built by this package contain no paths and no server text.
* **`timeLimit`** now applies to uploads on both protocols (the SFTP upload timer used to be cleared immediately and FTP only rejected without stopping the transfer). Creating the folders, the transfer, the size check and the rename are each limited by `timeLimit`; give a larger value for large files. On timeout the connection used by the upload is destroyed (no data is sent afterwards), the instance reconnects with the same settings (FTP replays the successful `cwd` calls) to delete the temporary file, and the promise rejects with `ftpUploadCore timeout[<timeLimit>]` (during the rename: `... while renaming, fpRemote may or may not be updated`). On SFTP, other operations running on the same instance at that moment fail too; on FTP the ones that are waiting run after the reconnection.
* **Folders of the target.** `upload`, `mkdir` and `syncToRemote` create the missing folders one by one. `fdRemote` of `syncToRemote` may be missing: when the server refuses to list it and the package confirms that it does not exist, it counts as an empty folder and is created by the uploads (it is not created when `fdLocal` contains no files). Confirmed means for FTP that the replies to `MLST` (where supported) and `CWD` say so and the name is not in the listing of the parent folder, or the parent folder is confirmed missing in the same way; for SFTP that `LSTAT` answers `SSH_FX_NO_SUCH_FILE`. In every other case (no permission, `fdRemote` is a file, the query fails or times out) the call rejects with the error of the listing, for example `ftpLs: the server request failed (<code>)`, before anything is uploaded, and so does a subfolder of `fdRemote` that cannot be listed. `mkdir` creates the **parent** folders of the path it is given: `mkdir('backup/x')` creates `backup`, and for `mkdir('./x')` there is nothing to create, so it resolves `ok` without sending a command. A folder that already exists is used as it is, also when it is a symbolic link to a folder (SFTP). If the server refuses to create a folder, it is queried once more, and it counts as created when it is a folder by then (for example because another client created it at the same time).
* **Streaming.** FTP now reads the local file as a stream instead of loading it into memory, and `upload` no longer changes the working directory (it used to `cwd` into the target folder and back to `/`). SFTP writes the file with parallel SFTP write requests instead of `fastPut`.
* **`syncToRemote`** processes files one by one and stops at the first file that fails; it never deletes remote files that are missing in `fdLocal` (files already uploaded stay, the failed one keeps its old content, except when the rejection says `fpRemote is updated, but can not remove the old file ...`: that file already has the new content). The SFTP version now forwards its 4th argument like FTP does (`levelLimit`, `forceOverwriteWhenSync`, `onTrace`).
* **Progress callback.** The `cbProcess` function of `upload` and `syncToRemote` receives `{ progress, name, fpRemote, fpLocal }`; an error it throws or a rejected promise it returns is ignored (it neither stops the transfer nor aborts the process).
* **`onTrace`** (4th argument of `upload`, option of `syncToRemote`) receives frozen events (`timeout`, `transfer`, `verify`, `temp`, `move`, `hostKey`, `reconnect`; see the JSDoc of `upload`).
* **Limits.** Temporary files left by a crashed process or by a connection that could not be re-established are not cleaned up automatically. The permissions and owner of a replaced file are not preserved, and a target that is a symbolic link is replaced by the new file. An FTP server that refuses a query with a generic 550 text (or in another language) cannot be told apart from "no such file". Only the upload reads the raw SFTP `STAT` code: the SFTP library used by the other operations (`stat`, `isFile`, `isFolder`, `cwd`, and the query of the remote file before a download) reports a general failure as `ENOENT` too.

## Connection behavior
* **`conn`.** `conn()` resolves only when the connection is usable (FTP: the server greeting `220` was received and the login was accepted; SFTP: logged in and the SFTP channel is open) and is limited by `timeLimit`. A refused login rejects with the reply code of an FTP server (`ftpConn: can not connect to the server (530)`) or with `AUTHENTICATION` for SFTP; the message never contains the account or the password. A failure rejects with a fixed message (`ftpConn: can not connect to the server (<code>)` or `ftpConn timeout[<timeLimit>]`), never with an uncaught exception; `<code>` is a Node error code, an FTP reply code or `AUTHENTICATION`/`HANDSHAKE_TIMEOUT`/`CLOSED`/`UNKNOWN`. An SFTP server whose host key does not match `hostFingerprint` rejects with `host key fingerprint mismatch` instead (see *SFTP host key*). Operations called while `conn()` is still pending wait for it. After a failed `conn()` the instance is treated as not connected (`quit()` still resolves).
* **Calls at the same time.** You may call operations of one instance without waiting for the previous one. **FTP** has a single control connection, so the operations (all except `conn` and `quit`) are run one after another in the order of the calls: the next one starts after the previous one has succeeded or failed, a failure does not affect the ones behind it, and `syncToLocal` and `syncToRemote` count as one operation each. `timeLimit` of an operation starts when its turn comes, without the time spent waiting. The local file of an `upload` is looked up and read when its turn comes, so you may call `download` and then `upload` of the same local file without waiting in between; an invalid argument is still rejected at once. Create several instances to transfer files over FTP in parallel. **SFTP** runs the operations of one instance in parallel, as before, and the local file of an `upload` must exist when you call.
* **Paths and options are fixed when you call.** On both protocols, `download`, `upload`, `syncToLocal` and `syncToRemote` resolve a relative local path (also `fdDownloadTemp`) against the working directory of the process at the moment of the call and read the options once. Calling `process.chdir` or changing the options object afterwards has no effect on that call. `cbProcess` still receives `fpLocal` as you gave it.
* **`quit` does not wait.** The operation that is running fails because its connection is closed (on FTP, one that is waiting for a reply of the server ends after that reply or after `timeLimit`). The FTP operations that are still waiting for their turn send nothing and reject with `FTP has not been initialized. please use 'conn' to construct FTP`, also when `conn()` is called again in the meantime. Wait for your operations before you call `quit()`.
* **`timeLimit` covers every operation** (`conn`, `quit`, `ls`, `stat`, `isFile`, `isFolder`, `mkdir`, `cwd`, `pwd`, download, upload, listing during sync). On timeout the promise rejects (`<operation> timeout[<timeLimit>]`, FTP single commands `ftpRaw[<command>] timeout[<timeLimit>]`) and **the connection used by that call is destroyed**, so no data is sent or received afterwards; on SFTP other operations running on the same connection fail too (`<operation>: the connection to the server is closed (TIMEOUT)`). The next operation, including an FTP one that was waiting for its turn, reconnects with the same settings.
* **Connection lost.** An operation whose control connection closes before the reply rejects with `<operation>: the connection to the server is closed (<code>)`; nothing is silently re-sent on another connection. A download or an upload that loses the connection during the transfer rejects with an `Error` instead, with the same form on both protocols: `ftpDownload: transfer failed (<code>), fpLocal is not changed` and `ftpUpload: transfer failed (<code>), fpRemote is not changed`, where `err.code` is for example `'CLOSED'`; if the server or the local file system had already reported an error, the code of that error is kept (see *Errors*). An SFTP server that ends only the SFTP channel counts as a closed connection too, and the instance closes that connection. If the server closes the connection (e.g. idle timeout), the next operation reconnects with the same settings (FTP and SFTP alike) and restores the working directory first: FTP **changes to the folder reached by the successful `cwd` calls** (see *Working directory*), SFTP checks that the folder of the last successful `cwd` is still a folder. If that fails (the folder is gone), it rejects with `<operation>: can not restore the working directory after reconnecting (<code>), please use 'conn' to construct FTP` and `conn()` is required again.
* **Working directory (`cwd`, `pwd`).** SFTP has no server-side working directory: `cwd(path)` changes it on the client side (it resolves to the new absolute path and rejects with `ftpCwd: invalid fpRemote: must be an existing folder` if it is not an existing folder), and relative paths of every following operation are resolved against it; `pwd()` returns it. `conn()` resets it. For FTP `cwd` and `pwd` are server commands. After a `cwd` with a relative path the package also asks for the absolute path with `PWD` and uses it after a reconnection; if the server does not support `PWD` or its reply cannot be used, all successful `cwd` calls are replayed in order. If the `PWD` is not answered within `timeLimit`, `cwd` rejects with `ftpRaw[pwd] timeout[<timeLimit>]` and the working directory stays as it was.
* **Paths.** Absolute paths stay absolute in `mkdir`, `upload` and `syncToRemote`, and `..`, names that start with `.` and names with spaces are used as given (FTP rejects whitespace at the start or end of a whole path, and at the end of a folder name where folders are created; see *Path and argument safety*). `mkdir` creates the parent folders of the given **file path** (its last segment is treated as a file name).
* **`onTrace`** is also accepted as an option of `conn`, `quit`, `ls`, `stat`, `isFile`, `isFolder`, `mkdir`, `cwd` and `pwd` (and the listing phase of sync) and receives `connect`, `reconnect` and `timeout` events, and for SFTP a `hostKey` event before each `connect` or `reconnect` event of a connection whose key exchange was completed (see *SFTP host key*). When several operations wait for the same reconnection, only the one that started it receives the `hostKey` event.
* **FTP folder listing.** `ls` (and the listing phase of `syncToLocal` and `syncToRemote`, at every level) resolves an empty list for a folder without entries. If the server answers the listing with an error reply (`425`, `426`, `451`, `550`, ...), whether at once or after the data connection was opened, and whether or not some entries had already arrived, it rejects with `ftpLs: the server request failed (<code>)`, so a sync does not take an error for an empty or complete folder (only the `fdRemote` of `syncToRemote` may be missing, see *Folders of the target*). A listing sent over a data connection is therefore complete only when the final reply of the server has arrived; a server that never sends it runs into `timeLimit`. The listing must be in the Unix form (the permissions may be followed by `.`, `+` or `@`) or in the DOS form; if any line cannot be parsed the whole call rejects with `ftpLs: invalid listing from the server: must not contain lines that can not be parsed`, so entries are never left out silently. Empty lines, the `total` line and the entries `.` and `..` are skipped. Some servers report success without any line for a folder that does not exist: when the listing is empty and the server confirms that `fdRemote` is not a folder, `ls` and `syncToLocal` reject with `ftpLs: fdRemote is not a folder`; when this cannot be confirmed (the server does not support the query, or refuses it) the result stays `[]`.
* **FTP servers without `MLST`.** The kind of a remote path is read from `MLST`. If the server answers that it does not support this command (`500`, `501`, `502`, `504`), it is not sent again on that connection, and `stat`, `isFile`, `isFolder`, `mkdir`, transfers and syncs use other commands: a path with a `SIZE` is a file, a path that `CWD` accepts is a folder (the working directory is restored at once, and if that fails the connection is replaced), and otherwise the listing of the parent folder decides. `mtime` of `stat` is then `''`. A transfer still needs `SIZE`: without it `download` rejects with `ftpDownload: can not get the size of file fpRemote`, and an upload with `ftpUpload: can not get the size of the uploaded temporary file (<code>), fpRemote is not changed`.
* **Single call options.** The options argument of every method (`conn`, `quit`, `ls`, `stat`, `isFile`, `isFolder`, `download`, `upload`, `syncToLocal`, `syncToRemote`, `mkdir`, `cwd`, `pwd`) must be a plain object (its prototype is `Object.prototype` or `null`), and only its own properties are read. Any other value (a function or an array carrying the keys, a class instance, a `Map`, a primitive) and an object that cannot be read (a revoked Proxy) are treated as not given, as is a key whose getter throws: the defaults apply and nothing is thrown. `syncToLocal` and `syncToRemote` take only `levelLimit`, `forceOverwriteWhenSync`, `fdDownloadTemp` and `onTrace` from it; other keys are not passed on. **Exception:** `download` and `syncToLocal` read `fdDownloadTemp`, a write target (see *Download behavior*), strictly: for these two methods an options argument that is not a plain object or cannot be read is rejected (`ftpDownload: invalid opt: must be a readable object`, `ftpSyncToLocal: ...`) before anything is written or sent, and a given but invalid `fdDownloadTemp` is rejected too. `undefined` and `null` are still "not given" everywhere.
* **Errors.** Errors that come from the server, the SFTP/FTP library or the local file system (a refused command, a missing remote folder, a transfer that fails, a full disk) reject with an `Error` whose message is made only of fixed words and a code: `<operation>: the server request failed (<code>)` (`ls`, `stat`/`isFile`/`isFolder` when they reject, `mkdir`, `cwd`, `pwd`, `quit`), `ftpDownload: transfer failed (<code>), fpLocal is not changed`, `ftpUpload: transfer failed (<code>), fpRemote is not changed`, `ftpUpload: can not read fpLocal (<code>), fpRemote is not changed` and `ftpUpload: can not create the folder of fpRemote (<code>), fpRemote is not changed`. The failures of an upload after the transfer use the same form: `ftpUpload: can not get the size of the uploaded temporary file (<code>), fpRemote is not changed`, `ftpUpload: uploaded size[<n>] does not match local size[<n>] (SIZE_MISMATCH), fpRemote is not changed`, `ftpUpload: fpLocal was changed during upload (LOCAL_CHANGED), fpRemote is not changed` (only a change of the size is detected), `ftpUpload: can not rename the temporary file to fpRemote (<code>), ...` and `ftpUpload: fpRemote is updated, but can not remove the old file ... (<code>)` (see *Upload behavior*). `err.code` keeps the original code (FTP reply code or SFTP status code as a number, otherwise a code string such as `ENOSPC`, `ERR_BAD_PATH`, `ERR_GENERIC_CLIENT` or, for a connection lost during a transfer, `CLOSED`; `UNKNOWN` if there is none; `TIMEOUT` when deleting the renamed old file ran out of time (the new content is already in place) and `CLOSED` when the connection could not be re-established for that step or for the size check or the rename; a temporary file that cannot be deleted never changes the code, it only adds the suffix), and `err.errOrigin` holds the original error, which may contain paths and server text (the password and `user:password` pairs are masked, the account name on its own is not; a password shorter than 4 characters is not searched for in free text), or `null` when there is none. For an SFTP download whose transfer fails, the code is the SFTP status number of the server (for example `3` for permission denied, `4` for a general failure) or the Node error code of the local write (for example `ENOSPC`). Messages built by this package are still strings (connection lost outside a transfer, timeout, invalid arguments, invalid names and listings from the server, the checks of a download and the upload's time limit), and `stat` still resolves `{ err }` with the text of the server's reply (credentials masked).
* **Constructor options.** `WFtp(opt)` reads `opt` the same way (a plain object, own properties only, each key read once). `hostname`, `username`, `password`, `transportation`, `hostFingerprint` and `fdDownloadTemp` are strict (`undefined` and `null` mean "not given": `transportation` then selects `'FTP'`, `fdDownloadTemp` the default folder, and without `hostFingerprint` the host key is not verified): when given but invalid they throw `invalid opt.<key>: must be ...` (the message never contains the value; `hostname`, `username` and `password` are required, so a missing value throws too), and an `opt` that is not a plain object (a function or an array carrying the keys, a class instance, a `Map`, a primitive) or cannot be read (a revoked Proxy) throws `invalid opt: must be a readable object`. `port` (a positive integer, otherwise 21 for FTP and 22 for SFTP) and `timeLimit` (a number greater than 0 after conversion to an integer, otherwise `60000`) keep treating an unexpected value as "not given", also when reading it throws.

## SFTP host key
An SFTP server proves its identity with its host key. Set `hostFingerprint` to the fingerprint of that key, and the server is verified **before the user name and the password are sent**, on the first connection and on every automatic reconnection. Without it any server that answers at that address is accepted, as before, and it receives the password.

```js
let ftp = WFtp({
    transportation: 'SFTP',
    hostname: '{hostname}',
    username: '{username}',
    password: '{password}',
    hostFingerprint: 'SHA256:{43 base64 characters}',
})
```

**How to get the fingerprint**

1. *From the server (preferred).* Ask its administrator for the output of `ssh-keygen -lf <public host key file>`, for example `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`, and copy the part that starts with `SHA256:`.
2. *From a connection.* A connection reports the key it met through `onTrace`. The code below runs without `hostFingerprint`, so the user name and the password are sent to whatever server answers: run it only on a network you trust, and compare the value with the administrator or with another trusted source before you use it.

```js
await ftp.conn({
    onTrace: (ev) => {
        if (ev.type === 'hostKey') {
            console.log(ev.fingerprint, ev.verified) //SHA256:..., false
        }
    },
})
```

A server usually has one key per algorithm (Ed25519, ECDSA, RSA), each with its own fingerprint, and one of them is negotiated for the connection. The event shows the key that was really used; if you copy the value from the server and do not know which key will be used, list the fingerprints of all its keys.

**How to fill it in**

* **Format.** The OpenSSH form `SHA256:<base64>` with 43 base64 characters and no `=` at the end, or a non-empty array of such strings. The connection is accepted if the host key matches any of them, so list the old and the new fingerprint while the server changes its key, and remove the old one afterwards.
* **Invalid values.** The option is strict: any other value (an `MD5:` fingerprint, a trailing `=`, surrounding whitespace, an empty string, an empty array, an array with one invalid item, a getter that throws) makes `WFtp(...)` throw `invalid opt.hostFingerprint: must be an OpenSSH fingerprint ('SHA256:' and 43 base64 characters without '=') or a non-empty array of them`; it is never replaced by "do not verify". `undefined` and `null` mean "not given".
* **SFTP only.** FTP has no host key, so giving the option (any value other than `undefined` and `null`) while `transportation` is not `'SFTP'` throws `invalid opt.hostFingerprint: must be used together with opt.transportation 'SFTP'`.

**What happens**

* **Match.** The `hostKey` event is `{ type: 'hostKey', fingerprint, verified: true }`. Without `hostFingerprint` it is the same event with `verified: false`.
* **Mismatch.** The connection is closed before the user name and the password are sent, and `conn()`, or the operation that needed the reconnection, rejects with `host key fingerprint mismatch`. The message contains neither fingerprint. No `hostKey` event is emitted; the `connect` or `reconnect` event has `ok: false` (`connect` also has `code: 'HOST_KEY_MISMATCH'`). If the connection is lost while an upload is transferring, the package reconnects only to remove its temporary file: a mismatch found then does not change the error of the upload (`ftpUpload: transfer failed (<code>), fpRemote is not changed, can not remove the remote temporary file`), and the next operation rejects with the fixed message. Find out why the key changed before you replace the value.

## Path and argument safety
FTP sends every command as one line (`CR LF`) on the control connection, so a path that contains a line break could smuggle a second command (for example `a.txt\r\nDELE b.txt`). The strings below are therefore checked **before anything is sent** (before a lost connection is re-established and before a local folder is created), and the promise rejects with a fixed message that never repeats the value.

| Where | Rejected characters | Message |
| --- | --- | --- |
| FTP: remote path of `ls`, `stat`, `isFile`, `isFolder`, `mkdir`, `cwd`, `download`, `upload`, `syncToLocal`, `syncToRemote` | `U+0000`–`U+001F` (includes `NUL`, `TAB`, `LF`, `CR`) and `U+007F` | `<op>: invalid <fdRemote or fpRemote>: must not contain control characters` (a value that cannot be turned into a string: `... must be a string`) |
| FTP: `username` and `password` (sent as `USER`/`PASS`), checked by `conn()` before any connection is opened | same | `ftpConn: invalid opt.username: must not contain control characters` (`opt.password` likewise) |
| FTP: remote paths that `syncToRemote` builds from local file and folder names, checked before the remote folder is listed (nothing is uploaded) | same | `ftpSyncToRemote: invalid fdLocal: must not contain file or folder names with control characters` |
| FTP: remote path of the same operations (the FTP library trims every command, so such a path would refer to another file) | whitespace at the **start or end** of the path (as defined by JavaScript `String.prototype.trim`: space, `U+00A0`, `U+2028`, `U+3000`, `U+FEFF`, ...) | `<op>: invalid <fdRemote or fpRemote>: must not start or end with whitespace characters` |
| FTP: `mkdir`, `upload` and `syncToRemote` (`fdRemote`) | the same whitespace at the end of any folder name in the path (folders are created one by one, so the trailing part would be trimmed) | `<op>: invalid <fdRemote or fpRemote>: must not contain folder names ending with whitespace characters` |
| FTP: local names that `syncToRemote` turns into remote paths, checked before the remote folder is listed (nothing is uploaded) | the same whitespace at the end of any local file or folder name | `ftpSyncToRemote: invalid fdLocal: must not contain file or folder names ending with whitespace characters` |
| SFTP: remote path of the same operations (SFTP packets carry the length, so there are no extra lines to inject) | `NUL` only | `<op>: invalid <fdRemote or fpRemote>: must not contain a NUL character` |

`<op>` is `ftpLs`, `ftpStat` (also for `isFile`/`isFolder`), `ftpMkdir`, `ftpCwd`, `ftpDownload`, `ftpUpload`, `ftpSyncToLocal` or `ftpSyncToRemote`.

* **Other characters.** Characters above `U+007F`, including `U+0085`, are ordinary characters (their UTF-8 bytes contain no `CR`, `LF` or `NUL`) and are accepted inside a path; the ones that count as whitespace (`U+00A0`, `U+2028`, ...) are rejected at the positions listed above. Whitespace inside a path (`my dir/a b.txt`, `dir/ a.txt`) is fine. `username` and `password` are not checked for surrounding whitespace.
* **Non-string values.** Every path that is required (see *Required paths*), the paths of `download` and `upload`, and the path of `ls` must be a non-empty primitive string: a number, boolean, array, object (also one with a `toString`) or `String` wrapper is rejected as it is, without being converted. `ls` alone has a default, `'.'`, used when its path is `undefined` or `null`. The login name and password must be non-empty primitive strings too; anything else makes the constructor throw.
* **Required paths.** `fdRemote` of `syncToLocal` and `syncToRemote` and `fpRemote` of `cwd`, `stat`, `isFile`, `isFolder` and `mkdir` have no default and must be a non-empty primitive string on both protocols: when it is missing (`undefined`, `null`), an empty string or not a string at all the call rejects with `<op>: invalid <fdRemote or fpRemote>: must be a non-empty string` before anything is sent or created locally (the value is never converted to a string). Pass `'.'` to work on the current remote folder. (`ls` defaults to `'.'`.)
* **Not covered.** Local file paths given by the caller are not checked by these rules. SFTP `username` and `password` are not checked (they travel inside the SSH authentication messages, not as command lines).
* **Last guard.** Any FTP command that still contains a control character is not sent (`ftpCommand: invalid command: must not contain control characters`).

SFTP rejects `NUL` because a server such as OpenSSH `sftp-server` ends the whole session when it receives it.

### Names reported by the server (`syncToLocal`, `syncToRemote`)
A server decides the names it lists, so a hostile or broken server could report `../x`, `C:\x` or `\\host\share\x` and make a sync write outside the local target folder. Every name of every listed folder (including empty folders and folders that `levelLimit` does not enter) is therefore checked while the tree is listed, **before any file is downloaded or uploaded**; one bad name rejects the whole sync with a fixed message (it never contains the name), so you never end up with a partial sync that looks successful. This applies to FTP and SFTP.

| Sync | Rejected names | Message |
| --- | --- | --- |
| both | not a single file or folder name: empty, `.`, `..`, or containing `/` or `NUL` | `ftpSyncToRemote: invalid name from the server: must be a single file or folder name` (upload direction) |
| `syncToLocal` | the same, plus names containing `\` (on every platform) and a resolved local path that is not inside `fdLocal` | `ftpSyncToLocal: invalid name from the server: must be a file or folder name that can be saved inside fdLocal` |
| `syncToLocal` on Windows | `:` (drive letters such as `C:x` or `q:x`, NTFS data streams), `<`, `>`, `"`, `\|`, `?`, `*` and control characters `U+0001`–`U+001F` (Windows cannot create such files), a trailing dot or space (including `.. ` and `...`; ordinary Windows programs would treat `a.txt.` as `a.txt`), reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM0`–`COM9`, `LPT0`–`LPT9`, `CONIN$`, `CONOUT$`, also with an extension such as `nul.txt` or `aux.c`, which older Windows versions treat as devices) | as above |
| `syncToLocal` on Windows | two different remote files that differ only in letter case and would be saved as the same local file | `ftpSyncToLocal: invalid names from the server: must not differ only in letter case` |
| both, FTP only | two entries of one folder that have the same name after parsing (see the last item below); a line that is repeated without any difference counts once | `ftpSyncToLocal: invalid names from the server: must not be the same within a folder` (`ftpSyncToRemote: ...`) |
| `syncToLocal`, FTP only | a name with a control character (`U+0001`–`U+001F`, `U+007F`), which cannot be sent back to the server (on Windows the row above already covers all of them except `U+007F`) | `ftpSyncToLocal: invalid name from the server: must not contain control characters` |

* The local target folder itself (`fdLocal`) is still created if it does not exist; nothing else is written when the sync is rejected.
* On Linux and macOS, `:`, `<`, `>`, `"`, `|`, `?`, `*`, control characters, trailing dots or spaces and the Windows device names are legal file names and are accepted. `\` is rejected there too, although it is a legal character on those systems.
* `syncToRemote` only checks the first row: the server names are never turned into local paths (so names such as `a\b` or `a?b` on a Linux server do not affect an upload).
* The name and path checks use `isFileName` and `isPathInside` of [wsemi](https://github.com/yuda-lyu/wsemi).
* **Links inside `fdLocal`.** A link (junction, directory symbolic link, volume mount point) that points to a folder, and a link whose target is missing, reject the whole sync (both directions) before anything is sent: `ftpSyncToLocal: invalid fdLocal: must not contain a link to a folder or a broken link` (`ftpSyncToRemote: ...`). A link that points to a file is followed (its content is compared and uploaded; a download replaces the link itself with a regular file). Only the levels that `levelLimit` lists are checked: deeper folders are outside the operation.
* **Links on the server.** A sync does not follow a link that the server lists: it is handled as a file. `syncToLocal` therefore stops at a link that points to a folder with `ftpDownload: fpRemote is not a file` (the files before it have been saved), and downloads a file behind a link again on every run, because the listed size is that of the link. `syncToRemote` replaces a link to a file with the uploaded file, and uploads the files below a link to a folder again on every run. Keep such links out of the folder you sync.
* Not covered: on NTFS volumes with short names enabled, a name such as `LONGFI~1.TXT` refers to an existing long file name inside the same folder; on macOS (case-insensitive by default) two remote files that differ only in case or Unicode normalization overwrite each other without an error. On Windows the case comparison follows the lower-case form of each letter, which may differ from a particular volume's table for rare characters.
* `ls` does not check names. For FTP the names are decoded as UTF-8 (bytes that are not valid UTF-8 become `U+FFFD`), and the listing parser also trims leading and trailing whitespace and normalizes names to Unicode NFC, so `syncToLocal` requests the trimmed name; SFTP returns the names as the server reports them. If you build local paths from `ls` results yourself, validate each name first.

## Installation

Requires **Node.js 22.12 or later**. The SFTP library, `ssh2-sftp-client` 13, is an ES module and declares `node >= 22.12`. The package entry `dist/w-ftp.umd.js` (what both `require('w-ftp')` and `import WFtp from 'w-ftp'` load) calls `require()` on that library as soon as it is loaded, so on a Node.js that cannot `require()` ES modules it fails with `ERR_REQUIRE_ESM`, even if you only use FTP. Node.js 22.12.x may print an `ExperimentalWarning` when it first does so.

### Using npm(ES6 module):
```alias
npm i w-ftp
```

#### Example for FTP download:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-ftp/blob/master/g-ftp-download.mjs)]
```alias
import path from 'path'
import fs from 'fs'
import WFtp from './src/WFtp.mjs'
// import WFtp from './dist/w-ftp.umd.js'


//st
let fp = path.resolve('../', './_data', 'settings.json')
let j = fs.readFileSync(fp, 'utf8')
let st = JSON.parse(j)
console.log(st)


async function test_dw() {
    let r

    let ftp = WFtp({
        transportation: 'FTP',
        hostname: st.FTP.dw.hostname,
        port: st.FTP.dw.port,
        username: st.FTP.dw.username,
        password: st.FTP.dw.password,
    })
    // console.log('ftp', ftp)

    await ftp.conn()

    async function core() {

        let fps = await ftp.ls('.')
        console.log('ftp.ls', fps[0], fps.length)

        r = await ftp.stat('./DECL_202108.csv')
        console.log('ftp.stat', r)

        r = await ftp.isFile('./DECL_20210805055044.csv')
        console.log('ftp.isFile', r)

        r = await ftp.isFile('./test/DECL_20210805055044.csv')
        console.log('ftp.isFile', r)

        r = await ftp.isFolder('./DECL_20210805055044.csv')
        console.log('ftp.isFolder', r)

        r = await ftp.download('./DECL_20210805055044.csv', './_test_download_client/DECL_20210805055044.csv', (p) => {
            console.log('ftp.download p', p.name, p.progress)
        })
        console.log('ftp.download', r)

        r = await ftp.syncToLocal('.', './_test_download_client', (p) => {
            console.log('ftp.syncToLocal p', p.name, p.progress)
        }, { forceOverwriteWhenSync: false })
        console.log('ftp.syncToLocal', r)

    }
    await core()
        .catch((err) => {
            console.log(err)
        })

    r = await ftp.quit()
    console.log('ftp.quit', r)

}
test_dw()
    .catch((err) => {
        console.log(err)
    })
// ftp.ls {
//   name: 'DECL_202108.csv',
//   type: 0,
//   time: 1692318720000,
//   size: 218690,
//   owner: 'ftp',
//   group: 'ftp',
//   userPermissions: { read: true, write: true, exec: false },
//   groupPermissions: { read: true, write: true, exec: false },
//   otherPermissions: { read: true, write: true, exec: false },
//   mtime: '2023-08-18T16:32:00+08:00',
//   isFolder: false
// } 5
// ftp.stat {
//   rmlst: {
//     code: 250,
//     text: '250-Listing ./DECL_202108.csv\n' +
//       ' type=file;size=218690;modify=20230818083200.283;perms=awrfd; /DECL_202108.csv\n' +
//       '250 End',
//     isMark: false,
//     isError: false
//   },
//   mtime: '2023-08-18T16:32:00+08:00',
//   isFolder: false,
//   isFile: true,
//   rsize: { code: 213, text: '213 218690', isMark: false, isError: false },
//   size: 218690
// }
// ftp.isFile true
// ftp.isFile true
// ftp.isFolder false
// ftp.download p DECL_20210805055044.csv 4.7320871554333515
// ftp.download p DECL_20210805055044.csv 9.464174310866703
// ftp.download p DECL_20210805055044.csv 14.196261466300053
// ftp.download p DECL_20210805055044.csv 18.928348621733406
// ftp.download p DECL_20210805055044.csv 23.660435777166754
// ftp.download p DECL_20210805055044.csv 28.392522932600105
// ftp.download p DECL_20210805055044.csv 33.12461008803346
// ftp.download p DECL_20210805055044.csv 37.85669724346681
// ftp.download p DECL_20210805055044.csv 42.58878439890016
// ftp.download p DECL_20210805055044.csv 47.32087155433351
// ftp.download p DECL_20210805055044.csv 52.05295870976686
// ftp.download p DECL_20210805055044.csv 56.78504586520021
// ftp.download p DECL_20210805055044.csv 61.517133020633565
// ftp.download p DECL_20210805055044.csv 66.24922017606691
// ftp.download p DECL_20210805055044.csv 70.98130733150026
// ftp.download p DECL_20210805055044.csv 75.71339448693362
// ftp.download p DECL_20210805055044.csv 80.44548164236697
// ftp.download p DECL_20210805055044.csv 85.17756879780032
// ftp.download p DECL_20210805055044.csv 89.90965595323367
// ftp.download p DECL_20210805055044.csv 94.64174310866701
// ftp.download p DECL_20210805055044.csv 99.37383026410038
// ftp.download p DECL_20210805055044.csv 100
// ftp.download ok
// ftp.syncToLocal p DECL_202108.csv 29.967533952169738
// ftp.syncToLocal p DECL_202108.csv 59.935067904339476
// ftp.syncToLocal p DECL_202108.csv 89.90260185650921
// ftp.syncToLocal p DECL_202108.csv 100
// ftp.syncToLocal p DECL_20210805055629.csv 4.709754616437716
// ftp.syncToLocal p DECL_20210805055629.csv 9.419509232875432
// ftp.syncToLocal p DECL_20210805055629.csv 14.129263849313148
// ftp.syncToLocal p DECL_20210805055629.csv 18.839018465750865
// ftp.syncToLocal p DECL_20210805055629.csv 23.548773082188582
// ftp.syncToLocal p DECL_20210805055629.csv 28.258527698626295
// ftp.syncToLocal p DECL_20210805055629.csv 32.968282315064016
// ftp.syncToLocal p DECL_20210805055629.csv 37.67803693150173
// ftp.syncToLocal p DECL_20210805055629.csv 42.38779154793944
// ftp.syncToLocal p DECL_20210805055629.csv 47.097546164377164
// ftp.syncToLocal p DECL_20210805055629.csv 51.80730078081488
// ftp.syncToLocal p DECL_20210805055629.csv 56.51705539725259
// ftp.syncToLocal p DECL_20210805055629.csv 61.22681001369031
// ftp.syncToLocal p DECL_20210805055629.csv 65.93656463012803
// ftp.syncToLocal p DECL_20210805055629.csv 70.64631924656575
// ftp.syncToLocal p DECL_20210805055629.csv 75.35607386300346
// ftp.syncToLocal p DECL_20210805055629.csv 80.06582847944118
// ftp.syncToLocal p DECL_20210805055629.csv 84.77558309587889
// ftp.syncToLocal p DECL_20210805055629.csv 89.4853377123166
// ftp.syncToLocal p DECL_20210805055629.csv 94.19509232875433
// ftp.syncToLocal p DECL_20210805055629.csv 98.90484694519203
// ftp.syncToLocal p DECL_20210805055629.csv 100
// ftp.syncToLocal p DECL_202109.csv 30.538818913415255
// ftp.syncToLocal p DECL_202109.csv 61.07763782683051
// ftp.syncToLocal p DECL_202109.csv 91.61645674024575
// ftp.syncToLocal p DECL_202109.csv 100
// ftp.syncToLocal p DECL_202108.csv 29.967533952169738
// ftp.syncToLocal p DECL_202108.csv 59.935067904339476
// ftp.syncToLocal p DECL_202108.csv 89.90260185650921
// ftp.syncToLocal p DECL_202108.csv 100
// ftp.syncToLocal p DECL_20210805055044.csv 4.7320871554333515
// ftp.syncToLocal p DECL_20210805055044.csv 9.464174310866703
// ftp.syncToLocal p DECL_20210805055044.csv 14.196261466300053
// ftp.syncToLocal p DECL_20210805055044.csv 18.928348621733406
// ftp.syncToLocal p DECL_20210805055044.csv 23.660435777166754
// ftp.syncToLocal p DECL_20210805055044.csv 28.392522932600105
// ftp.syncToLocal p DECL_20210805055044.csv 33.12461008803346
// ftp.syncToLocal p DECL_20210805055044.csv 37.85669724346681
// ftp.syncToLocal p DECL_20210805055044.csv 42.58878439890016
// ftp.syncToLocal p DECL_20210805055044.csv 47.32087155433351
// ftp.syncToLocal p DECL_20210805055044.csv 52.05295870976686
// ftp.syncToLocal p DECL_20210805055044.csv 56.78504586520021
// ftp.syncToLocal p DECL_20210805055044.csv 61.517133020633565
// ftp.syncToLocal p DECL_20210805055044.csv 66.24922017606691
// ftp.syncToLocal p DECL_20210805055044.csv 70.98130733150026
// ftp.syncToLocal p DECL_20210805055044.csv 75.71339448693362
// ftp.syncToLocal p DECL_20210805055044.csv 80.44548164236697
// ftp.syncToLocal p DECL_20210805055044.csv 85.17756879780032
// ftp.syncToLocal p DECL_20210805055044.csv 89.90965595323367
// ftp.syncToLocal p DECL_20210805055044.csv 94.64174310866701
// ftp.syncToLocal p DECL_20210805055044.csv 99.37383026410038
// ftp.syncToLocal p DECL_20210805055044.csv 100
// ftp.syncToLocal {
//   num: 5,
//   files: [
//     { path: './DECL_202108.csv', reason: 'no local file' },
//     { path: './DECL_20210805055629.csv', reason: 'no local file' },
//     { path: './DECL_202109.csv', reason: 'no local file' },
//     { path: './test/DECL_202108.csv', reason: 'no local file' },
//     { path: './test/DECL_20210805055044.csv', reason: 'no local file' }
//   ]
// }
// ftp.quit ok

```

#### Example for FTP upload:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-ftp/blob/master/g-ftp-upload.mjs)]
```alias
import path from 'path'
import fs from 'fs'
import WFtp from './src/WFtp.mjs'
// import WFtp from './dist/w-ftp.umd.js'


//st
let fp = path.resolve('../', './_data', 'settings.json')
let j = fs.readFileSync(fp, 'utf8')
let st = JSON.parse(j)
console.log(st)


async function test_up() {
    let r

    let ftp = WFtp({
        transportation: 'FTP',
        hostname: st.FTP.up.hostname,
        port: st.FTP.up.port,
        username: st.FTP.up.username,
        password: st.FTP.up.password,
    })
    // console.log('ftp', ftp)

    await ftp.conn()

    async function core() {

        let fps = await ftp.ls('.')
        console.log('ftp.ls', fps[0], fps.length) //_test_upload_srv預先建置test2資料夾, 故fps.length=1

        r = await ftp.stat('./DECL_202108.csv')
        console.log('ftp.stat', r)

        r = await ftp.stat('./L1-DECL_202108.csv')
        console.log('ftp.stat', r)

        r = await ftp.isFile('./DECL_20210805055044.csv')
        console.log('ftp.isFile', r)

        r = await ftp.isFile('./L1-DECL_20210805055044.csv')
        console.log('ftp.isFile', r)

        r = await ftp.isFile('./test/DECL_20210805055044.csv')
        console.log('ftp.isFile', r)

        r = await ftp.isFile('./test/L2-DECL_20210805055044.csv')
        console.log('ftp.isFile', r)

        r = await ftp.isFolder('./DECL_20210805055044.csv')
        console.log('ftp.isFolder', r)

        r = await ftp.isFolder('./test2')
        console.log('ftp.isFolder', r)

        r = await ftp.upload('./_test_upload_client/L1-DECL_20210805055044.csv', './L1-DECL_20210805055044.csv', (p) => {
            console.log('ftp.upload p', p.name, p.progress)
        })
        console.log('ftp.upload', r)

        r = await ftp.upload('./_test_upload_client/test/test2/L3-DECL_202108.csv', './test/test2/L3-DECL_202108.csv', (p) => {
            console.log('ftp.upload p', p.name, p.progress)
        })
        console.log('ftp.upload', r)

        r = await ftp.syncToRemote('./_test_upload_client', '.', (p) => {
            console.log('ftp.syncToRemote p', p.name, p.progress)
        }, { forceOverwriteWhenSync: false })
        console.log('ftp.syncToRemote', r)

    }
    await core()
        .catch((err) => {
            console.log(err)
        })

    r = await ftp.quit()
    console.log('ftp.quit', r)

}
test_up()
    .catch((err) => {
        console.log(err)
    })
// ftp.ls {
//   name: 'test2',
//   type: 1,
//   time: 1692430740000,
//   size: 0,
//   owner: 'ftp',
//   group: 'ftp',
//   userPermissions: { read: true, write: true, exec: true },
//   groupPermissions: { read: true, write: true, exec: true },
//   otherPermissions: { read: true, write: true, exec: true },
//   mtime: '2023-08-19T23:39:00+08:00',
//   isFolder: true
// } 1
// ftp.stat {
//   rmlst: { err: "Error: 550 Couldn't open the file or directory" },
//   mtime: '',
//   isFolder: false,
//   isFile: false,
//   rsize: { err: "Error: 550 Couldn't open the file or directory" },
//   size: 0
// }
// ftp.stat {
//   rmlst: { err: "Error: 550 Couldn't open the file or directory" },
//   mtime: '',
//   isFolder: false,
//   isFile: false,
//   rsize: { err: "Error: 550 Couldn't open the file or directory" },
//   size: 0
// }
// ftp.isFile false
// ftp.isFile false
// ftp.isFile false
// ftp.isFile false
// ftp.isFolder false
// ftp.isFolder true
// ftp.upload p L1-DECL_20210805055044.csv 75.71339448693362
// ftp.upload p L1-DECL_20210805055044.csv 100
// ftp.upload ok
// ftp.upload p L3-DECL_202108.csv 100
// ftp.upload ok
// ftp.syncToRemote p L1-DECL_202108.csv 100
// ftp.syncToRemote p L2-DECL_202108.csv 100
// ftp.syncToRemote p L2-DECL_20210805055044.csv 75.71339448693362
// ftp.syncToRemote p L2-DECL_20210805055044.csv 100
// ftp.syncToRemote p L3-DECL_20210805055044.csv 75.71339448693362
// ftp.syncToRemote p L3-DECL_20210805055044.csv 100
// ftp.syncToRemote {
//   num: 4,
//   files: [
//     { name: './L1-DECL_202108.csv', reason: 'no Remote file' },
//     { name: './test/L2-DECL_202108.csv', reason: 'no Remote file' },
//     {
//       name: './test/L2-DECL_20210805055044.csv',
//       reason: 'no Remote file'
//     },
//     {
//       name: './test/test2/L3-DECL_20210805055044.csv',
//       reason: 'no Remote file'
//     }
//   ]
// }
// ftp.quit ok

```

#### Example for SFTP download:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-ftp/blob/master/g-sftp-download.mjs)]
```alias
import path from 'path'
import fs from 'fs'
import WFtp from './src/WFtp.mjs'
// import WFtp from './dist/w-ftp.umd.js'


//st
let fp = path.resolve('../', './_data', 'settings.json')
let j = fs.readFileSync(fp, 'utf8')
let st = JSON.parse(j)
console.log(st)


async function test_dw() {
    let r

    let ftp = WFtp({
        transportation: 'SFTP',
        hostname: st.SFTP.hostname,
        port: st.SFTP.port,
        username: st.SFTP.username,
        password: st.SFTP.password,
    })
    // console.log('ftp', ftp)

    await ftp.conn()

    async function core() {

        let fps = await ftp.ls('./_test_download_srv')
        console.log('ftp.ls', fps[0], fps.length)

        r = await ftp.stat('./_test_download_srv/DECL_202108.csv')
        console.log('ftp.stat', r)

        r = await ftp.isFile('./_test_download_srv/DECL_20210805055044.csv')
        console.log('ftp.isFile', r)

        r = await ftp.isFile('./_test_download_srv/test/DECL_20210805055044.csv')
        console.log('ftp.isFile', r)

        r = await ftp.isFolder('./_test_download_srv/DECL_20210805055044.csv')
        console.log('ftp.isFolder', r)

        r = await ftp.download('./_test_download_srv/DECL_20210805055044.csv', './_test_download_client/DECL_20210805055044.csv', (p) => {
            console.log('ftp.download p', p.name, p.progress)
        })
        console.log('ftp.download', r)

        r = await ftp.download('./_test_download_srv/test/DECL_202108.csv', './_test_download_client/test/DECL_202108.csv', (p) => {
            console.log('ftp.download p', p.name, p.progress)
        })
        console.log('ftp.download', r)

        r = await ftp.syncToLocal('./_test_download_srv', './_test_download_client', (p) => {
            console.log('ftp.syncToLocal p', p.name, p.progress)
        }, { forceOverwriteWhenSync: false })
        console.log('ftp.syncToLocal', r)

    }
    await core()
        .catch((err) => {
            console.log(err)
        })

    r = await ftp.quit()
    console.log('ftp.quit', r)

}
test_dw()
    .catch((err) => {
        console.log(err)
    })
// ftp.ls {
//   type: '-',
//   name: 'DECL_202108.csv',
//   size: 218690,
//   modifyTime: 1692347520000,
//   accessTime: 1692692553000,
//   rights: { user: 'rw', group: '***', other: '***' },
//   owner: 0,
//   group: 0,
//   longname: '-rw-******    1 -        -          218690 Aug 18 16:32 DECL_202108.csv',
//   atime: '2023-08-22T16:22:33+08:00',
//   mtime: '2023-08-18T16:32:00+08:00',
//   isFolder: false
// } 5
// ftp.stat {
//   mode: 33152,
//   uid: 0,
//   gid: 0,
//   size: 218690,
//   accessTime: 1692692553000,
//   modifyTime: 1692347520000,
//   isDirectory: false,
//   isFile: true,
//   isBlockDevice: false,
//   isCharacterDevice: false,
//   isSymbolicLink: false,
//   isFIFO: false,
//   isSocket: false,
//   atime: '2023-08-22T16:22:33+08:00',
//   mtime: '2023-08-18T16:32:00+08:00',
//   name: './_test_download_srv/DECL_202108.csv'
// }
// ftp.isFile true
// ftp.isFile true
// ftp.isFolder false
// ftp.download p DECL_20210805055044.csv 2.3660435777166757
// ftp.download p DECL_20210805055044.csv 4.7320871554333515
// ftp.download p DECL_20210805055044.csv 7.098130733150026
// ftp.download p DECL_20210805055044.csv 9.464174310866703
// ftp.download p DECL_20210805055044.csv 11.830217888583377
// ftp.download p DECL_20210805055044.csv 14.196261466300053
// ftp.download p DECL_20210805055044.csv 16.56230504401673
// ftp.download p DECL_20210805055044.csv 18.928348621733406
// ftp.download p DECL_20210805055044.csv 21.29439219945008
// ftp.download p DECL_20210805055044.csv 23.660435777166754
// ftp.download p DECL_20210805055044.csv 26.02647935488343
// ftp.download p DECL_20210805055044.csv 28.392522932600105
// ftp.download p DECL_20210805055044.csv 30.758566510316783
// ftp.download p DECL_20210805055044.csv 33.12461008803346
// ftp.download p DECL_20210805055044.csv 35.49065366575013
// ftp.download p DECL_20210805055044.csv 37.85669724346681
// ftp.download p DECL_20210805055044.csv 40.222740821183486
// ftp.download p DECL_20210805055044.csv 42.58878439890016
// ftp.download p DECL_20210805055044.csv 44.95482797661683
// ftp.download p DECL_20210805055044.csv 47.32087155433351
// ftp.download p DECL_20210805055044.csv 49.68691513205019
// ftp.download p DECL_20210805055044.csv 52.05295870976686
// ftp.download p DECL_20210805055044.csv 54.41900228748354
// ftp.download p DECL_20210805055044.csv 56.78504586520021
// ftp.download p DECL_20210805055044.csv 59.15108944291689
// ftp.download p DECL_20210805055044.csv 61.517133020633565
// ftp.download p DECL_20210805055044.csv 63.883176598350246
// ftp.download p DECL_20210805055044.csv 66.24922017606691
// ftp.download p DECL_20210805055044.csv 68.6152637537836
// ftp.download p DECL_20210805055044.csv 70.98130733150026
// ftp.download p DECL_20210805055044.csv 73.34735090921694
// ftp.download p DECL_20210805055044.csv 75.71339448693362
// ftp.download p DECL_20210805055044.csv 78.0794380646503
// ftp.download p DECL_20210805055044.csv 80.44548164236697
// ftp.download p DECL_20210805055044.csv 82.81152522008365
// ftp.download p DECL_20210805055044.csv 85.17756879780032
// ftp.download p DECL_20210805055044.csv 87.543612375517
// ftp.download p DECL_20210805055044.csv 89.90965595323367
// ftp.download p DECL_20210805055044.csv 92.27569953095035
// ftp.download p DECL_20210805055044.csv 94.64174310866701
// ftp.download p DECL_20210805055044.csv 97.0077866863837
// ftp.download p DECL_20210805055044.csv 99.37383026410038
// ftp.download p DECL_20210805055044.csv 100
// ftp.download ok
// ftp.download p DECL_202108.csv 14.983766976084869
// ftp.download p DECL_202108.csv 29.967533952169738
// ftp.download p DECL_202108.csv 44.951300928254604
// ftp.download p DECL_202108.csv 59.935067904339476
// ftp.download p DECL_202108.csv 74.91883488042434
// ftp.download p DECL_202108.csv 89.90260185650921
// ftp.download p DECL_202108.csv 100
// ftp.download ok
// ftp.syncToLocal p DECL_202108.csv 14.983766976084869
// ftp.syncToLocal p DECL_202108.csv 29.967533952169738
// ftp.syncToLocal p DECL_202108.csv 44.951300928254604
// ftp.syncToLocal p DECL_202108.csv 59.935067904339476
// ftp.syncToLocal p DECL_202108.csv 74.91883488042434
// ftp.syncToLocal p DECL_202108.csv 89.90260185650921
// ftp.syncToLocal p DECL_202108.csv 100
// ftp.syncToLocal p DECL_20210805055629.csv 2.354877308218858
// ftp.syncToLocal p DECL_20210805055629.csv 4.709754616437716
// ftp.syncToLocal p DECL_20210805055629.csv 7.064631924656574
// ftp.syncToLocal p DECL_20210805055629.csv 9.419509232875432
// ftp.syncToLocal p DECL_20210805055629.csv 11.774386541094291
// ftp.syncToLocal p DECL_20210805055629.csv 14.129263849313148
// ftp.syncToLocal p DECL_20210805055629.csv 16.484141157532008
// ftp.syncToLocal p DECL_20210805055629.csv 18.839018465750865
// ftp.syncToLocal p DECL_20210805055629.csv 21.19389577396972
// ftp.syncToLocal p DECL_20210805055629.csv 23.548773082188582
// ftp.syncToLocal p DECL_20210805055629.csv 25.90365039040744
// ftp.syncToLocal p DECL_20210805055629.csv 28.258527698626295
// ftp.syncToLocal p DECL_20210805055629.csv 30.613405006845156
// ftp.syncToLocal p DECL_20210805055629.csv 32.968282315064016
// ftp.syncToLocal p DECL_20210805055629.csv 35.323159623282876
// ftp.syncToLocal p DECL_20210805055629.csv 37.67803693150173
// ftp.syncToLocal p DECL_20210805055629.csv 40.03291423972059
// ftp.syncToLocal p DECL_20210805055629.csv 42.38779154793944
// ftp.syncToLocal p DECL_20210805055629.csv 44.7426688561583
// ftp.syncToLocal p DECL_20210805055629.csv 47.097546164377164
// ftp.syncToLocal p DECL_20210805055629.csv 49.45242347259602
// ftp.syncToLocal p DECL_20210805055629.csv 51.80730078081488
// ftp.syncToLocal p DECL_20210805055629.csv 54.162178089033745
// ftp.syncToLocal p DECL_20210805055629.csv 56.51705539725259
// ftp.syncToLocal p DECL_20210805055629.csv 58.87193270547145
// ftp.syncToLocal p DECL_20210805055629.csv 61.22681001369031
// ftp.syncToLocal p DECL_20210805055629.csv 63.58168732190917
// ftp.syncToLocal p DECL_20210805055629.csv 65.93656463012803
// ftp.syncToLocal p DECL_20210805055629.csv 68.29144193834689
// ftp.syncToLocal p DECL_20210805055629.csv 70.64631924656575
// ftp.syncToLocal p DECL_20210805055629.csv 73.0011965547846
// ftp.syncToLocal p DECL_20210805055629.csv 75.35607386300346
// ftp.syncToLocal p DECL_20210805055629.csv 77.71095117122232
// ftp.syncToLocal p DECL_20210805055629.csv 80.06582847944118
// ftp.syncToLocal p DECL_20210805055629.csv 82.42070578766003
// ftp.syncToLocal p DECL_20210805055629.csv 84.77558309587889
// ftp.syncToLocal p DECL_20210805055629.csv 87.13046040409776
// ftp.syncToLocal p DECL_20210805055629.csv 89.4853377123166
// ftp.syncToLocal p DECL_20210805055629.csv 91.84021502053547
// ftp.syncToLocal p DECL_20210805055629.csv 94.19509232875433
// ftp.syncToLocal p DECL_20210805055629.csv 96.54996963697319
// ftp.syncToLocal p DECL_20210805055629.csv 98.90484694519203
// ftp.syncToLocal p DECL_20210805055629.csv 100
// ftp.syncToLocal p DECL_202109.csv 15.269409456707628
// ftp.syncToLocal p DECL_202109.csv 30.538818913415255
// ftp.syncToLocal p DECL_202109.csv 45.808228370122876
// ftp.syncToLocal p DECL_202109.csv 61.07763782683051
// ftp.syncToLocal p DECL_202109.csv 76.34704728353813
// ftp.syncToLocal p DECL_202109.csv 91.61645674024575
// ftp.syncToLocal p DECL_202109.csv 100
// ftp.syncToLocal p DECL_20210805055044.csv 2.3660435777166757
// ftp.syncToLocal p DECL_20210805055044.csv 4.7320871554333515
// ftp.syncToLocal p DECL_20210805055044.csv 7.098130733150026
// ftp.syncToLocal p DECL_20210805055044.csv 9.464174310866703
// ftp.syncToLocal p DECL_20210805055044.csv 11.830217888583377
// ftp.syncToLocal p DECL_20210805055044.csv 14.196261466300053
// ftp.syncToLocal p DECL_20210805055044.csv 16.56230504401673
// ftp.syncToLocal p DECL_20210805055044.csv 18.928348621733406
// ftp.syncToLocal p DECL_20210805055044.csv 21.29439219945008
// ftp.syncToLocal p DECL_20210805055044.csv 23.660435777166754
// ftp.syncToLocal p DECL_20210805055044.csv 26.02647935488343
// ftp.syncToLocal p DECL_20210805055044.csv 28.392522932600105
// ftp.syncToLocal p DECL_20210805055044.csv 30.758566510316783
// ftp.syncToLocal p DECL_20210805055044.csv 33.12461008803346
// ftp.syncToLocal p DECL_20210805055044.csv 35.49065366575013
// ftp.syncToLocal p DECL_20210805055044.csv 37.85669724346681
// ftp.syncToLocal p DECL_20210805055044.csv 40.222740821183486
// ftp.syncToLocal p DECL_20210805055044.csv 42.58878439890016
// ftp.syncToLocal p DECL_20210805055044.csv 44.95482797661683
// ftp.syncToLocal p DECL_20210805055044.csv 47.32087155433351
// ftp.syncToLocal p DECL_20210805055044.csv 49.68691513205019
// ftp.syncToLocal p DECL_20210805055044.csv 52.05295870976686
// ftp.syncToLocal p DECL_20210805055044.csv 54.41900228748354
// ftp.syncToLocal p DECL_20210805055044.csv 56.78504586520021
// ftp.syncToLocal p DECL_20210805055044.csv 59.15108944291689
// ftp.syncToLocal p DECL_20210805055044.csv 61.517133020633565
// ftp.syncToLocal p DECL_20210805055044.csv 63.883176598350246
// ftp.syncToLocal p DECL_20210805055044.csv 66.24922017606691
// ftp.syncToLocal p DECL_20210805055044.csv 68.6152637537836
// ftp.syncToLocal p DECL_20210805055044.csv 70.98130733150026
// ftp.syncToLocal p DECL_20210805055044.csv 73.34735090921694
// ftp.syncToLocal p DECL_20210805055044.csv 75.71339448693362
// ftp.syncToLocal p DECL_20210805055044.csv 78.0794380646503
// ftp.syncToLocal p DECL_20210805055044.csv 80.44548164236697
// ftp.syncToLocal p DECL_20210805055044.csv 82.81152522008365
// ftp.syncToLocal p DECL_20210805055044.csv 85.17756879780032
// ftp.syncToLocal p DECL_20210805055044.csv 87.543612375517
// ftp.syncToLocal p DECL_20210805055044.csv 89.90965595323367
// ftp.syncToLocal p DECL_20210805055044.csv 92.27569953095035
// ftp.syncToLocal p DECL_20210805055044.csv 94.64174310866701
// ftp.syncToLocal p DECL_20210805055044.csv 97.0077866863837
// ftp.syncToLocal p DECL_20210805055044.csv 99.37383026410038
// ftp.syncToLocal p DECL_20210805055044.csv 100
// ftp.syncToLocal {
//   num: 4,
//   files: [
//     {
//       path: './_test_download_srv/DECL_202108.csv',
//       reason: 'no local file'
//     },
//     {
//       path: './_test_download_srv/DECL_20210805055629.csv',
//       reason: 'no local file'
//     },
//     {
//       path: './_test_download_srv/DECL_202109.csv',
//       reason: 'no local file'
//     },
//     {
//       path: './_test_download_srv/test/DECL_20210805055044.csv',
//       reason: 'no local file'
//     }
//   ]
// }
// ftp.quit ok

```

#### Example for SFTP upload:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-ftp/blob/master/g-sftp-upload.mjs)]
```alias
import path from 'path'
import fs from 'fs'
import WFtp from './src/WFtp.mjs'
// import WFtp from './dist/w-ftp.umd.js'


//st
let fp = path.resolve('../', './_data', 'settings.json')
let j = fs.readFileSync(fp, 'utf8')
let st = JSON.parse(j)
console.log(st)


async function test_up() {
    let r

    let ftp = WFtp({
        transportation: 'SFTP',
        hostname: st.SFTP.hostname,
        port: st.SFTP.port,
        username: st.SFTP.username,
        password: st.SFTP.password,
    })
    // console.log('ftp', ftp)

    await ftp.conn()

    async function core() {

        let fps = await ftp.ls('./_test_upload_srv')
        console.log('ftp.ls', fps[0], fps.length)

        r = await ftp.stat('./_test_upload_srv/DECL_202108.csv')
        console.log('ftp.stat', r)

        r = await ftp.stat('./_test_upload_srv/L1-DECL_202108.csv')
        console.log('ftp.stat', r)

        r = await ftp.isFile('./_test_upload_srv/DECL_20210805055044.csv')
        console.log('ftp.isFile', r)

        r = await ftp.isFile('./_test_upload_srv/L1-DECL_20210805055044.csv')
        console.log('ftp.isFile', r)

        r = await ftp.isFile('./_test_upload_srv/test/DECL_20210805055044.csv')
        console.log('ftp.isFile', r)

        r = await ftp.isFile('./_test_upload_srv/test/L2-DECL_20210805055044.csv')
        console.log('ftp.isFile', r)

        r = await ftp.isFolder('./_test_upload_srv/DECL_20210805055044.csv')
        console.log('ftp.isFolder', r)

        r = await ftp.isFolder('./_test_upload_srv/test2')
        console.log('ftp.isFolder', r)

        r = await ftp.upload('./_test_upload_client/L1-DECL_20210805055044.csv', './_test_upload_srv/L1-DECL_20210805055044.csv', (p) => {
            console.log('ftp.upload p', p.name, p.progress)
        })
        console.log('ftp.upload', r)

        r = await ftp.upload('./_test_upload_client/test/test2/L3-DECL_202108.csv', './_test_upload_srv/test/test2/L3-DECL_202108.csv', (p) => {
            console.log('ftp.upload p', p.name, p.progress)
        })
        console.log('ftp.upload', r)

        r = await ftp.syncToRemote('./_test_upload_client', './_test_upload_srv', (p) => {
            console.log('ftp.syncToRemote p', p.name, p.progress)
        }, { forceOverwriteWhenSync: false })
        console.log('ftp.syncToRemote', r)

    }
    await core()
        .catch((err) => {
            console.log(err)
        })

    r = await ftp.quit()
    console.log('ftp.quit', r)

}
test_up()
    .catch((err) => {
        console.log(err)
    })
// ftp.ls {
//   type: 'd',
//   name: 'test2',
//   size: 0,
//   modifyTime: 1692529018000,
//   accessTime: 1692692728000,
//   rights: { user: 'rwx', group: '***', other: '***' },
//   owner: 0,
//   group: 0,
//   longname: 'drwx******    1 -        -               0 Aug 20 18:56 test2',
//   atime: '2023-08-22T16:25:28+08:00',
//   mtime: '2023-08-20T18:56:58+08:00',
//   isFolder: true
// } 1
// ftp.stat {
//   err: 'Error: _xstat: No such file: ./_test_upload_srv/DECL_202108.csv'
// }
// ftp.stat {
//   err: 'Error: _xstat: No such file: ./_test_upload_srv/L1-DECL_202108.csv'
// }
// ftp.isFile false
// ftp.isFile false
// ftp.isFile false
// ftp.isFile false
// ftp.isFolder false
// Ftp.stat then {
//   mode: 16832,
//   uid: 0,
//   gid: 0,
//   size: 0,
//   accessTime: 1692692728000,
//   modifyTime: 1692529018000,
//   isDirectory: true,
//   isFile: false,
//   isBlockDevice: false,
//   isCharacterDevice: false,
//   isSymbolicLink: false,
//   isFIFO: false,
//   isSocket: false
// }
// ftp.isFolder true
// ftp.upload p L1-DECL_20210805055044.csv 2.3660435777166757
// ftp.upload p L1-DECL_20210805055044.csv 4.7320871554333515
// ftp.upload p L1-DECL_20210805055044.csv 7.098130733150026
// ftp.upload p L1-DECL_20210805055044.csv 9.464174310866703
// ftp.upload p L1-DECL_20210805055044.csv 11.830217888583377
// ftp.upload p L1-DECL_20210805055044.csv 14.196261466300053
// ftp.upload p L1-DECL_20210805055044.csv 16.56230504401673
// ftp.upload p L1-DECL_20210805055044.csv 18.928348621733406
// ftp.upload p L1-DECL_20210805055044.csv 21.29439219945008
// ftp.upload p L1-DECL_20210805055044.csv 23.660435777166754
// ftp.upload p L1-DECL_20210805055044.csv 26.02647935488343
// ftp.upload p L1-DECL_20210805055044.csv 28.392522932600105
// ftp.upload p L1-DECL_20210805055044.csv 30.758566510316783
// ftp.upload p L1-DECL_20210805055044.csv 33.12461008803346
// ftp.upload p L1-DECL_20210805055044.csv 35.49065366575013
// ftp.upload p L1-DECL_20210805055044.csv 37.85669724346681
// ftp.upload p L1-DECL_20210805055044.csv 40.222740821183486
// ftp.upload p L1-DECL_20210805055044.csv 42.58878439890016
// ftp.upload p L1-DECL_20210805055044.csv 44.95482797661683
// ftp.upload p L1-DECL_20210805055044.csv 47.32087155433351
// ftp.upload p L1-DECL_20210805055044.csv 49.68691513205019
// ftp.upload p L1-DECL_20210805055044.csv 52.05295870976686
// ftp.upload p L1-DECL_20210805055044.csv 54.41900228748354
// ftp.upload p L1-DECL_20210805055044.csv 56.78504586520021
// ftp.upload p L1-DECL_20210805055044.csv 59.15108944291689
// ftp.upload p L1-DECL_20210805055044.csv 61.517133020633565
// ftp.upload p L1-DECL_20210805055044.csv 63.883176598350246
// ftp.upload p L1-DECL_20210805055044.csv 66.24922017606691
// ftp.upload p L1-DECL_20210805055044.csv 68.6152637537836
// ftp.upload p L1-DECL_20210805055044.csv 70.98130733150026
// ftp.upload p L1-DECL_20210805055044.csv 73.34735090921694
// ftp.upload p L1-DECL_20210805055044.csv 75.71339448693362
// ftp.upload p L1-DECL_20210805055044.csv 78.0794380646503
// ftp.upload p L1-DECL_20210805055044.csv 80.44548164236697
// ftp.upload p L1-DECL_20210805055044.csv 82.81152522008365
// ftp.upload p L1-DECL_20210805055044.csv 85.17756879780032
// ftp.upload p L1-DECL_20210805055044.csv 87.543612375517
// ftp.upload p L1-DECL_20210805055044.csv 89.90965595323367
// ftp.upload p L1-DECL_20210805055044.csv 92.27569953095035
// ftp.upload p L1-DECL_20210805055044.csv 94.64174310866701
// ftp.upload p L1-DECL_20210805055044.csv 97.0077866863837
// ftp.upload p L1-DECL_20210805055044.csv 99.37383026410038
// ftp.upload p L1-DECL_20210805055044.csv 100
// ftp.upload ok
// ftp.upload p L3-DECL_202108.csv 14.983766976084869
// ftp.upload p L3-DECL_202108.csv 29.967533952169738
// ftp.upload p L3-DECL_202108.csv 44.951300928254604
// ftp.upload p L3-DECL_202108.csv 59.935067904339476
// ftp.upload p L3-DECL_202108.csv 74.91883488042434
// ftp.upload p L3-DECL_202108.csv 89.90260185650921
// ftp.upload p L3-DECL_202108.csv 100
// ftp.upload ok
// ftp.syncToRemote p L1-DECL_202108.csv 14.983766976084869
// ftp.syncToRemote p L1-DECL_202108.csv 29.967533952169738
// ftp.syncToRemote p L1-DECL_202108.csv 44.951300928254604
// ftp.syncToRemote p L1-DECL_202108.csv 59.935067904339476
// ftp.syncToRemote p L1-DECL_202108.csv 74.91883488042434
// ftp.syncToRemote p L1-DECL_202108.csv 89.90260185650921
// ftp.syncToRemote p L1-DECL_202108.csv 100
// ftp.syncToRemote p L2-DECL_202108.csv 14.983766976084869
// ftp.syncToRemote p L2-DECL_202108.csv 29.967533952169738
// ftp.syncToRemote p L2-DECL_202108.csv 44.951300928254604
// ftp.syncToRemote p L2-DECL_202108.csv 59.935067904339476
// ftp.syncToRemote p L2-DECL_202108.csv 74.91883488042434
// ftp.syncToRemote p L2-DECL_202108.csv 89.90260185650921
// ftp.syncToRemote p L2-DECL_202108.csv 100
// ftp.syncToRemote p L2-DECL_20210805055044.csv 2.3660435777166757
// ftp.syncToRemote p L2-DECL_20210805055044.csv 4.7320871554333515
// ftp.syncToRemote p L2-DECL_20210805055044.csv 7.098130733150026
// ftp.syncToRemote p L2-DECL_20210805055044.csv 9.464174310866703
// ftp.syncToRemote p L2-DECL_20210805055044.csv 11.830217888583377
// ftp.syncToRemote p L2-DECL_20210805055044.csv 14.196261466300053
// ftp.syncToRemote p L2-DECL_20210805055044.csv 16.56230504401673
// ftp.syncToRemote p L2-DECL_20210805055044.csv 18.928348621733406
// ftp.syncToRemote p L2-DECL_20210805055044.csv 21.29439219945008
// ftp.syncToRemote p L2-DECL_20210805055044.csv 23.660435777166754
// ftp.syncToRemote p L2-DECL_20210805055044.csv 26.02647935488343
// ftp.syncToRemote p L2-DECL_20210805055044.csv 28.392522932600105
// ftp.syncToRemote p L2-DECL_20210805055044.csv 30.758566510316783
// ftp.syncToRemote p L2-DECL_20210805055044.csv 33.12461008803346
// ftp.syncToRemote p L2-DECL_20210805055044.csv 35.49065366575013
// ftp.syncToRemote p L2-DECL_20210805055044.csv 37.85669724346681
// ftp.syncToRemote p L2-DECL_20210805055044.csv 40.222740821183486
// ftp.syncToRemote p L2-DECL_20210805055044.csv 42.58878439890016
// ftp.syncToRemote p L2-DECL_20210805055044.csv 44.95482797661683
// ftp.syncToRemote p L2-DECL_20210805055044.csv 47.32087155433351
// ftp.syncToRemote p L2-DECL_20210805055044.csv 49.68691513205019
// ftp.syncToRemote p L2-DECL_20210805055044.csv 52.05295870976686
// ftp.syncToRemote p L2-DECL_20210805055044.csv 54.41900228748354
// ftp.syncToRemote p L2-DECL_20210805055044.csv 56.78504586520021
// ftp.syncToRemote p L2-DECL_20210805055044.csv 59.15108944291689
// ftp.syncToRemote p L2-DECL_20210805055044.csv 61.517133020633565
// ftp.syncToRemote p L2-DECL_20210805055044.csv 63.883176598350246
// ftp.syncToRemote p L2-DECL_20210805055044.csv 66.24922017606691
// ftp.syncToRemote p L2-DECL_20210805055044.csv 68.6152637537836
// ftp.syncToRemote p L2-DECL_20210805055044.csv 70.98130733150026
// ftp.syncToRemote p L2-DECL_20210805055044.csv 73.34735090921694
// ftp.syncToRemote p L2-DECL_20210805055044.csv 75.71339448693362
// ftp.syncToRemote p L2-DECL_20210805055044.csv 78.0794380646503
// ftp.syncToRemote p L2-DECL_20210805055044.csv 80.44548164236697
// ftp.syncToRemote p L2-DECL_20210805055044.csv 82.81152522008365
// ftp.syncToRemote p L2-DECL_20210805055044.csv 85.17756879780032
// ftp.syncToRemote p L2-DECL_20210805055044.csv 87.543612375517
// ftp.syncToRemote p L2-DECL_20210805055044.csv 89.90965595323367
// ftp.syncToRemote p L2-DECL_20210805055044.csv 92.27569953095035
// ftp.syncToRemote p L2-DECL_20210805055044.csv 94.64174310866701
// ftp.syncToRemote p L2-DECL_20210805055044.csv 97.0077866863837
// ftp.syncToRemote p L2-DECL_20210805055044.csv 99.37383026410038
// ftp.syncToRemote p L2-DECL_20210805055044.csv 100
// ftp.syncToRemote p L3-DECL_20210805055044.csv 2.3660435777166757
// ftp.syncToRemote p L3-DECL_20210805055044.csv 4.7320871554333515
// ftp.syncToRemote p L3-DECL_20210805055044.csv 7.098130733150026
// ftp.syncToRemote p L3-DECL_20210805055044.csv 9.464174310866703
// ftp.syncToRemote p L3-DECL_20210805055044.csv 11.830217888583377
// ftp.syncToRemote p L3-DECL_20210805055044.csv 14.196261466300053
// ftp.syncToRemote p L3-DECL_20210805055044.csv 16.56230504401673
// ftp.syncToRemote p L3-DECL_20210805055044.csv 18.928348621733406
// ftp.syncToRemote p L3-DECL_20210805055044.csv 21.29439219945008
// ftp.syncToRemote p L3-DECL_20210805055044.csv 23.660435777166754
// ftp.syncToRemote p L3-DECL_20210805055044.csv 26.02647935488343
// ftp.syncToRemote p L3-DECL_20210805055044.csv 28.392522932600105
// ftp.syncToRemote p L3-DECL_20210805055044.csv 30.758566510316783
// ftp.syncToRemote p L3-DECL_20210805055044.csv 33.12461008803346
// ftp.syncToRemote p L3-DECL_20210805055044.csv 35.49065366575013
// ftp.syncToRemote p L3-DECL_20210805055044.csv 37.85669724346681
// ftp.syncToRemote p L3-DECL_20210805055044.csv 40.222740821183486
// ftp.syncToRemote p L3-DECL_20210805055044.csv 42.58878439890016
// ftp.syncToRemote p L3-DECL_20210805055044.csv 44.95482797661683
// ftp.syncToRemote p L3-DECL_20210805055044.csv 47.32087155433351
// ftp.syncToRemote p L3-DECL_20210805055044.csv 49.68691513205019
// ftp.syncToRemote p L3-DECL_20210805055044.csv 52.05295870976686
// ftp.syncToRemote p L3-DECL_20210805055044.csv 54.41900228748354
// ftp.syncToRemote p L3-DECL_20210805055044.csv 56.78504586520021
// ftp.syncToRemote p L3-DECL_20210805055044.csv 59.15108944291689
// ftp.syncToRemote p L3-DECL_20210805055044.csv 61.517133020633565
// ftp.syncToRemote p L3-DECL_20210805055044.csv 63.883176598350246
// ftp.syncToRemote p L3-DECL_20210805055044.csv 66.24922017606691
// ftp.syncToRemote p L3-DECL_20210805055044.csv 68.6152637537836
// ftp.syncToRemote p L3-DECL_20210805055044.csv 70.98130733150026
// ftp.syncToRemote p L3-DECL_20210805055044.csv 73.34735090921694
// ftp.syncToRemote p L3-DECL_20210805055044.csv 75.71339448693362
// ftp.syncToRemote p L3-DECL_20210805055044.csv 78.0794380646503
// ftp.syncToRemote p L3-DECL_20210805055044.csv 80.44548164236697
// ftp.syncToRemote p L3-DECL_20210805055044.csv 82.81152522008365
// ftp.syncToRemote p L3-DECL_20210805055044.csv 85.17756879780032
// ftp.syncToRemote p L3-DECL_20210805055044.csv 87.543612375517
// ftp.syncToRemote p L3-DECL_20210805055044.csv 89.90965595323367
// ftp.syncToRemote p L3-DECL_20210805055044.csv 92.27569953095035
// ftp.syncToRemote p L3-DECL_20210805055044.csv 94.64174310866701
// ftp.syncToRemote p L3-DECL_20210805055044.csv 97.0077866863837
// ftp.syncToRemote p L3-DECL_20210805055044.csv 99.37383026410038
// ftp.syncToRemote p L3-DECL_20210805055044.csv 100
// ftp.syncToRemote {
//   num: 4,
//   files: [
//     {
//       name: './_test_upload_srv/L1-DECL_202108.csv',
//       reason: 'no Remote file'
//     },
//     {
//       name: './_test_upload_srv/test/L2-DECL_202108.csv',
//       reason: 'no Remote file'
//     },
//     {
//       name: './_test_upload_srv/test/L2-DECL_20210805055044.csv',
//       reason: 'no Remote file'
//     },
//     {
//       name: './_test_upload_srv/test/test2/L3-DECL_20210805055044.csv',
//       reason: 'no Remote file'
//     }
//   ]
// }
// ftp.quit ok

```

## 用法
呼叫方式參考 `g-ftp-upload.mjs`、`g-ftp-download.mjs`;執行前須有可連線之 FTP 或 SFTP 伺服器。
```alias
import fs from 'fs'
import WFtp from 'w-ftp'

//前置條件: 有可連線之FTP或SFTP伺服器, 主機、port與帳密請換成實際值
let ftp = WFtp({
    transportation: 'FTP', //或'SFTP'
    hostname: '127.0.0.1',
    port: 21,
    username: 'user',
    password: 'password',
})

fs.writeFileSync('./report.csv', 'id,value\n1,100\n')

await ftp.conn()
try {
    await ftp.upload('./report.csv', './report.csv')
    let items = await ftp.ls('./')
    console.log(items.map((v) => v.name))
    // => [ 'report.csv' ] (伺服器根資料夾原本為空時)
    await ftp.download('./report.csv', './report-copy.csv')
    console.log(fs.readFileSync('./report-copy.csv', 'utf8'))
}
finally {
    await ftp.quit()
}
```

## Breaking changes
Versions after 1.0.124:

* **FTP `conn` includes the login.** It resolves after the server has accepted the account, rejects with `ftpConn: can not connect to the server (<code>)` when the server refuses it (`530` for a wrong password), and with `ftpConn timeout[<timeLimit>]` when the login is not answered. After a refused login the other operations reject with `FTP has not been initialized. please use 'conn' to construct FTP`; an operation whose automatic reconnection is refused rejects with `<operation>: can not reconnect to the server (<code>)`. Handle a wrong account at `conn()`, as for SFTP.
* **`syncToRemote` creates a missing `fdRemote`** on both protocols when the package can confirm that it does not exist; otherwise it rejects with the error of the listing (see *Folders of the target*). Check the folder with `isFolder` first if a mistyped `fdRemote` must be an error.
* **FTP `upload` looks up the local file when its turn comes**, not when you call. `ftpUpload: fpLocal is not a file` is therefore reported after the operations called before it have ended. Invalid arguments are still rejected at once.
* **`mkdir` rejects when the instance is not connected, also when there is nothing to create** (such as `mkdir('./x')`), on both protocols. On FTP such a call waits for its turn like every other operation.
* **FTP `ls('./x/')` gives the same result as `ls('./x')`** when the listing is empty and the server refuses the query about the folder (`550 Permission denied`): `[]`. The same applies to `syncToLocal`.
* **FTP `cwd` rejects with `ftpRaw[pwd] timeout[<timeLimit>]`** when the server accepts the folder but does not answer the `PWD` that follows; the working directory stays as it was. An error reply to that `PWD` still counts as success.
* **SFTP `download`, `upload`, `syncToLocal` and `syncToRemote` use the working directory of the process and the options as they are at the moment of the call** (see *Paths and options are fixed when you call*), as FTP does.

Versions after 1.0.123:

* **FTP operations of one instance run one after another** (see *Calls at the same time*). Calls that overlapped used to mix their commands on the control connection: uploads and downloads started together could report success with the content of another file, or fail. Such calls now give the right result, and they take the time of a sequence; `timeLimit` does not count the time spent waiting. An `ls` or `isFile` called during an FTP transfer now waits until the transfer has ended. `quit()` rejects the operations that are still waiting for their turn.
* **A download that loses the connection during the transfer rejects with an `Error`** on both protocols: `ftpDownload: transfer failed (<code>), fpLocal is not changed`, `err.code` for example `'CLOSED'`, the same form as an upload. It used to be the string `ftpDownload: the connection to the server is closed (<code>)` (or, on FTP, the message about the sizes). Code that compares this string must use `err.code`. A connection lost before the transfer starts is still reported with the string.
* **FTP servers that do not support `MLST` are supported** (see *FTP servers without `MLST`*). `isFile` and `isFolder` used to resolve `false` for every path there, `download` and `syncToLocal` rejected every file, and `upload` and `mkdir` failed when the folder already existed.
* **FTP `ls`, `syncToLocal` and `syncToRemote` reject a listing with lines that cannot be parsed.** Such lines used to be left out, so a folder could look empty and a sync could report success without those files. Permissions followed by `.` or `@` are now parsed (these entries used to be left out), and the name of a folder in a DOS listing is kept whole when it starts with digits (`2026 data` used to become `data`).
* **FTP `ls` and `syncToLocal` reject when the listing is empty and the server confirms that `fdRemote` is not a folder** (`ftpLs: fdRemote is not a folder`). They used to resolve `[]` and `{ num: 0, files: [] }`.
* **FTP syncs reject two entries of one folder with the same name** before any transfer; they used to be transferred onto the same file.
* **`download` rejects an `fpLocal` whose file name cannot be saved as it is on Windows** (see *Download behavior*). A trailing dot or space and device names such as `nul` used to create a file that most programs cannot open or delete; a name with `:` or another forbidden character used to fail with an error of the file system.
* **FTP `syncToLocal` rejects a listed name with a control character before any file is downloaded**, with `ftpSyncToLocal: invalid name from the server: must not contain control characters` (on Windows this concerns `U+007F`, the others were already rejected). It used to stop at that name with `ftpDownload: invalid fpRemote: ...` or `ftpLs: invalid fdRemote: ...`, after the files before it had been saved.
* **SFTP `upload`, `mkdir` and `syncToRemote` accept a target folder that is a symbolic link to a folder** (they used to reject with `'ERR_BAD_PATH'`), and uploads that create the same folder at the same time no longer fail.
* **The `type` and `isFolder` of an SFTP `ls` entry come from the attributes the server reports**; the text form of the entry, whose format the protocol does not define, is used only when the attributes have no kind.
* **After an FTP reconnection only the current folder is restored**, as one absolute path. A relative `cwd` now sends one more command, `PWD`.

Versions after 1.0.121:

* **`syncToLocal` and `syncToRemote` report an unreadable folder inside `fdLocal` as such**: they reject before anything is sent with an `Error` whose message is `ftpSyncToLocal: can not read fdLocal` (`ftpSyncToRemote: ...`) and whose `code` is the system error code, for example `'EPERM'`. It used to be the message about links.

Version 1.0.121:

* **A failed SFTP download reports the real error code** (`download` and `syncToLocal`). `err.code` is the SFTP status code as a number (for example `3` or `4`) when the server refuses to open, read or close the file, and the Node error code (for example `'ENOSPC'`) when the local file cannot be written; the message carries the same code, for example `ftpDownload: transfer failed (3), fpLocal is not changed`. It used to be `'ERR_GENERIC_CLIENT'` for almost every failure. Code that compares `err.code` with that string must compare the number or the Node error code.
* **An SFTP download that loses the connection during the transfer rejects with the string** `ftpDownload: the connection to the server is closed (<code>)`, as described in *Connection lost*. It used to reject in most cases with an `Error` whose code was `'ERR_GENERIC_CLIENT'`.
* **A remote file that gets shorter during an SFTP download is rejected at once** with the message about the sizes, also when the server does not answer the request to close the file. It used to run until `timeLimit` and reject with a timeout.
* **SFTP `download` accepts a symbolic link to a file.** It used to reject with `'ERR_BAD_PATH'` although `isFile` resolves `true` for it.
* **An SFTP server that ends only the SFTP channel counts as a closed connection for every operation**, and the instance closes that connection. It used to stay open next to the new one after the automatic reconnection.

Version 1.0.120:

* **FTP `ls` rejects when the server ends the listing with an error reply** (`451`, and also `425`, `426`, `550`, ... after the transfer has started; for example `ftpLs: the server request failed (451)`, `err.code` is `451`). It used to resolve an empty list, or the entries received so far, which could not be told apart from a folder that is really empty or complete. `syncToLocal` and `syncToRemote` reject likewise and transfer nothing; with `451` they used to treat the folder as empty. A folder without entries still resolves `[]`.
* **FTP listings sent over a data connection wait for the final reply of the server.** They used to resolve as soon as the data connection was closed. A server that never sends the final reply now makes the call reject with a timeout after `timeLimit`.
* **SFTP connections emit a `hostKey` event** to `onTrace` before the `connect` or `reconnect` event. Code that compares the whole sequence of events must take it into account.
* **`WFtp(opt)` reads the new strict option `hostFingerprint`** (see *SFTP host key*). It throws if the value is invalid or if `transportation` is not `'SFTP'`; the key used to be ignored. Without the option nothing is verified, as before.

Version 1.0.113:

* **FTP `quit()` resolves `'ok'`**, like SFTP. It used to resolve the object of the server reply (`{ code, text, isMark, isError }`), whose text can contain whatever the server writes, for example the account name. Code that read `code` or `text` from it must drop that.
* **The failures of an upload that come after the transfer are now `Error` objects** like the other transfer errors (see *Errors* under *Connection behavior*), not strings: the size check (`err.code` is `'SIZE_MISMATCH'`), a local file whose size changed during the upload (`'LOCAL_CHANGED'`), a size query or a rename that fails, and a temporary or old file that cannot be deleted. The messages now carry the code, for example `ftpUpload: uploaded size[4997] does not match local size[5000] (SIZE_MISMATCH), fpRemote is not changed`. Code that compared these values with a string must compare `err.message` or, better, `err.code`. An FTP upload whose control connection drops before the transfer starts now also rejects with that error form (it used to reject with the FTP library's own error).
* **Messages about an invalid `fdDownloadTemp` changed**: they are now `invalid opt.fdDownloadTemp: must be a non-empty string` or `invalid opt.fdDownloadTemp: must not contain a NUL character` (prefixed with `ftpDownload: ` or `ftpSyncToLocal: ` for those calls); they used to be a single text, `... must be a non-empty string without a NUL character`.
* **FTP `upload` rejects a refused `TYPE I`** before sending anything, with `ftpUpload: transfer failed (<code>), fpRemote is not changed`; it used to ignore the refusal and transfer in whatever mode the connection had. No `transfer` event is emitted for this failure.
* **An upload that replaces a file through the `.old` swap keeps the old file more often.** When the swap fails midway, the old file is restored only if the target is confirmed absent and deleted only if this upload's `.part` file is confirmed absent (see *Upload behavior*); otherwise it stays under its temporary name and the message says `..., the old file of fpRemote is kept (or may be kept) under a temporary name in the same folder`.
* **A 550 reply that reads as a refusal (denied, ASCII mode, in use, ...) no longer counts as "the file does not exist"**: for example, deleting the old file that the server refuses to query now rejects with `ftpUpload: fpRemote is updated, but can not remove the old file ...` instead of resolving.
* **SFTP upload reports the real `STAT` status code** when it cannot verify the temporary file: `err.code` is the SFTP status number (a general failure is `4`, not `ENOENT` as the SFTP library names it) or `CLOSED` when the connection is gone; a reply without a size is now `can not get the size of the uploaded temporary file (UNKNOWN)`, it used to be reported as a size mismatch.
* **`upload` rejects a `fpRemote` that is not a file path before connecting**, with the same message as before (it used to acquire or re-establish the connection first).
* **`upload` rejects an `fpLocal` that contains `NUL`** with `ftpUpload: invalid fpLocal: must not contain a NUL character` (it used to say `ftpUpload: fpLocal is not a file`).

Version 1.0.111:

* **Errors from the server, the SFTP/FTP library and the local file system are `Error` objects with fixed messages** (see *Errors* under *Connection behavior*). They used to be passed through with their original text, which may include remote and local paths (e.g. an SFTP `ls` of a missing folder, a full disk during `download`). Code that matched that text must use `err.code` or `err.errOrigin` instead; `err.code` is unchanged for server replies.
* **SFTP `cwd` of a missing or non-folder path** rejects with `ftpCwd: invalid fpRemote: must be an existing folder` (it was `ftpCwd: can not change the working directory, fpRemote is not a folder`).
* **SFTP reconnects automatically** when the server closes the connection, like FTP (see *Connection lost*); it used to require `conn()` again.
* **`syncToLocal` and `syncToRemote` reject a link to a folder, and a broken link, inside `fdLocal`** (see *Links inside `fdLocal`*). Such a folder used to be skipped silently by `syncToRemote`, and `syncToLocal` downloaded into its target outside `fdLocal`.
* **`syncToLocal` rejects with `ftpSyncToLocal: can not create fdLocal`** (an `Error`) when the local folder cannot be created, before anything is sent; `download` rejects `ftpDownload: can not create the folder of fpLocal` likewise.
* `upload` follows a link that points to a file, as `syncToRemote` does.
* **`download` into a file name containing `:` on Windows no longer leaves a stray file in `fdDownloadTemp`**: it is still transferred and then rejected while moving (`ftpDownload: can not move the downloaded file to fpLocal (EINVAL), fpLocal is not changed`).
* **`ls` takes a non-empty primitive string or nothing.** A number, boolean, array, object (also one with a `toString`) or `String` wrapper, and an empty string, now reject with `ftpLs: invalid fdRemote: must be a non-empty string` before anything is sent. FTP used to convert such a value to a string (`ls(2024)` listed folder `2024`); pass `'2024'`. `undefined` and `null` mean `'.'` on both protocols (`ls(null)` used to fail on SFTP).

Version 1.0.103:

* **Node.js 22.12 or later is required** (see *Installation*). `ssh2-sftp-client` was raised from `^12.1.1` to `^13.0.1`, and installing now also brings `@types/ssh2` and `@types/node` as runtime dependencies. The new version fixes a path traversal in that library's `downloadDir()` (GHSA-325f-j7f9-hxww). This package does not call `downloadDir()`, and `syncToLocal` already checked every name the server reports (see *Names reported by the server*), so the names it accepts and the API of this package are unchanged.

Version 1.0.100:

* **A required remote path that is not given is now rejected.** `syncToRemote(fdLocal)` without `fdRemote` used to upload every local file into the server's current folder (silently, whenever that folder had no sub-folders or `levelLimit` was `1`, overwriting files of the same name) and report success; `syncToLocal` without `fdRemote` listed the current folder. Now `fdRemote` of `syncToLocal` and `syncToRemote` and `fpRemote` of `cwd`, `stat`, `isFile`, `isFolder` and `mkdir` reject when they are `undefined`, `null`, an empty string or not a string (`ftpSyncToRemote: invalid fdRemote: must be a non-empty string`, `ftpStat: invalid fpRemote: ...`, ...), before anything is sent or created locally. FTP `stat()`/`isFile()`/`isFolder()` used to send a bare `MLST` and answer for the current folder, FTP `cwd()` sent a bare `CWD`, and SFTP `stat()` resolved an error object. To use the current folder pass `'.'`. SFTP `cwd` rejected a missing path before too, but its message changes from `ftpCwd: fpRemote is not an effective string` to `ftpCwd: invalid fpRemote: must be a non-empty string`. **A path that is not a string is now rejected on FTP too**, without being converted (a number, an array, an object with a `toString` or a `String` wrapper used to be turned into a string once and sent, so `syncToRemote(local, 2024)` and `cwd(2024)` worked on FTP; pass `'2024'`); SFTP already required a string. **`mkdir` with a missing or non-string path now rejects** (`ftpMkdir: invalid fpRemote: must be a non-empty string`) instead of resolving `'ok'` without doing anything (an array or number used to be converted on FTP and the folders were created). `ls` keeps its default `'.'` and, on FTP, its conversion of a non-string path. See *Path and argument safety*.
* **FTP: a `SIZE` reply that is not a non-negative integer now counts as "size unknown".** `stat()` returns `size: 0` with a string `rsize.err` (the same shape as when the server refuses `SIZE`) instead of reading, for example, `213 abc` as size `0`, and `download` rejects with `ftpDownload: can not get the size of file fpRemote` before transferring. Code that read `size` from such a reply must check `rsize.err`.
* **`download` rejects an `fpLocal` that contains `NUL` first** (`ftpDownload: invalid fpLocal: must not contain a NUL character`); it used to create folders, connect and query the server before the file system reported the error.
* **An error thrown by the `cbProcess` of `download` and `syncToLocal` no longer aborts the process** (it used to become an uncaught exception inside the socket or SFTP callback); like uploads, it is ignored and the transfer continues. **A `cbProcess` that returns a rejected promise** (an `async` function that throws, `Promise.reject(...)`, a thenable whose `then` throws) is ignored the same way in `download`, `upload`, `syncToLocal` and `syncToRemote`: it used to become an unhandled rejection, which stops a Node.js process by default.
* **On Linux and macOS, `syncToRemote` no longer reads a backslash in a local file name as a folder separator.** A local file `a\b.txt` used to be compared with, and uploaded to, the remote path `a/b.txt` (creating a folder `a`, and uploading again on every run); it is now handled as the single name `a\b.txt`. Windows is unchanged.

Version 1.0.97:

* **Times with a historical offset that is not a multiple of 15 minutes now name the exact instant.** `mtime` (FTP `ls` and `stat`) and `atime`/`mtime` (SFTP `ls` and `stat`) are formatted by `date2str` of [wsemi](https://github.com/yuda-lyu/wsemi): the offset is rounded to the nearest minute instead of to 15 minutes, and the clock fields follow that offset. This only affects hosts whose time zone had such an offset at that time, such as local mean time (mostly before 1972; `Pacific/Kiritimati` until October 1979): on a New York host, `1850-01-01T00:00:00Z` used to come out as `1849-12-31T19:03:58-05:00` (nearly 4 minutes off) and is now `1849-12-31T19:04:00-04:56`. Current offsets are all multiples of 15 minutes, so current times are unchanged.
* `wsemi` 1.9.98 or later is required. The package no longer imports `dayjs`, and the built file in `dist` no longer contains it.

Version 1.0.96:

* **FTP `stat()`: a `MLST` `modify` value (`YYYYMMDDHHmmss[.sss]`, RFC 3659) is now read as the UTC time it is**, without going through the host's local time. `mtime` used to be wrong when that UTC clock time does not exist in the host time zone (shifted by the daylight saving gap, or by a whole day for a day the zone skipped), and years `0000`–`0099` came out as `1900`–`1999`. A leap second (`23:59:60`) counts as the next second.
* **A time that cannot be read is now `''`**, like `mtime` when the server sends no `modify`: a `modify` value in another form or with fields outside their range (it used to roll over to another time, or give `'Invalid Date'`), SFTP `atime`/`mtime` when the server reports no times (used to be `'Invalid Date'`), and a time whose local year is outside `0000`–`9999`. Code that checked for `'Invalid Date'` must check for `''`.
* **FTP: `MLST` facts follow RFC 3659**: fact names and the `type` value are case-insensitive (`Type=File` is a file), `type` and `modify` are found in any position (a `modify` listed first used to be missed), facts repeated with different values are ignored, and the path name is never read as a fact. This changes `stat`, `isFile`, `isFolder`, `download` and the folder checks made by `upload` for servers that use upper case or other orders.
* `dayjs` is no longer listed in the dependencies of this package; it is installed through `wsemi`.

Version 1.0.93:

* **`fdDownloadTemp` is a write target and is no longer replaced by a default when it is invalid.** `WFtp({ fdDownloadTemp })` with a given but invalid value (not a string, an empty string, a string containing `NUL`, a getter that throws) now throws `invalid opt.fdDownloadTemp: must be a non-empty string without a NUL character`; `download(..., { fdDownloadTemp })` and `syncToLocal(..., { fdDownloadTemp })` reject with the same text prefixed by `ftpDownload: ` or `ftpSyncToLocal: `, before any local folder is created and before anything is sent. They used to fall back to the instance folder or `./_wftpDownloadTemp` silently. `undefined` and `null` still mean "not given".
* **`download` and `syncToLocal` reject an options argument that is not a plain object** (a function, an array, a class instance, a `Map`, a string, a number, a revoked Proxy; `undefined` and `null` are fine) with `ftpDownload: invalid opt: must be a readable object` or `ftpSyncToLocal: ...`; they used to treat it as not given. The other methods (`conn`, `quit`, `ls`, `stat`, `isFile`, `isFolder`, `upload`, `syncToRemote`, `mkdir`, `cwd`, `pwd`) still treat such an argument as not given.
* **`WFtp(opt)` rejects an `opt` that is not a plain object** with `invalid opt: must be a readable object` (a function or an array that carries `hostname`, `username` and `password` used to work; so did a class instance). A getter that throws for `hostname`, `username`, `password` (`invalid opt.<key>: must be a non-empty string`), `transportation` or `fdDownloadTemp` now throws the fixed `invalid opt.<key>: ...` message instead of the getter's own error, and a getter that throws for `port` or `timeLimit` now means "not given" instead of throwing.
* **`transportation: null` now means "not given" and selects `'FTP'`**, like `undefined` (every key treats `undefined` and `null` alike). It used to throw `invalid opt.transportation: must be one of 'FTP', 'SFTP'`. Any other invalid value (`'ftp'`, an empty string, a non-string, a getter that throws) still throws that message. Note that a `null` that comes from a missing configuration value now silently selects plain `FTP`; pass `'SFTP'` explicitly for SFTP.
* Requires `wsemi` 1.9.93 or later.

Version 1.0.85:

* On Windows, `syncToLocal` rejects the whole sync, before writing any file, when a listed name contains `<`, `>`, `"`, `|`, `?`, `*` or a control character `U+0001`–`U+001F`, with the `invalid name from the server` message. Such a name used to pass the name check and the sync then failed at that file, after the files before it had been saved (FTP reported a control character as `... must not contain control characters`). An empty folder with such a name, or one that `levelLimit` does not enter, used to be accepted (FTP rejected a control character only when it listed that folder) and now rejects the sync.
* On Linux and macOS, `syncToLocal` now rejects names containing `\` (they used to be saved there).
* A local junction of the mount-point kind (Windows) whose target is in another folder is now treated like any other directory link: `syncToLocal` and `syncToRemote` reject it as `fdLocal` (`fdLocal is not a folder`), and such a folder inside `fdLocal` is no longer listed, so `syncToRemote` does not upload its files and `syncToLocal` downloads the matching remote files again.
* Named pipes, sockets and device files are no longer treated as local files or folders; for example `upload` rejects them with `ftpUpload: fpLocal is not a file`.
* Requires `wsemi` 1.9.86 or later.

Version 1.0.82:

* **Security:** `syncToLocal` used to write files outside the local target folder when the server reported names such as `../x`, `a/../../x` or an absolute path (the sync even reported success). It now rejects the whole sync before writing any file (see *Names reported by the server*). On Windows it also rejects names with `\` or `:`, trailing dots or spaces, reserved device names (including `nul.txt`, `aux.c`) and pairs of files that differ only in letter case, which used to be saved, overwrite each other or fail halfway. `syncToRemote` rejects listed names that are not a single file or folder name.
* FTP rejects a remote path that starts or ends with whitespace, and `mkdir`, `upload` and `syncToRemote` reject folder names (including local ones for `syncToRemote`) ending with whitespace: the FTP library trims commands, so `upload(file, 'a.txt ')` used to overwrite `a.txt` and report success.
* Error messages built by this package no longer contain the value you passed in (errors passed through from the server, the SFTP/FTP library or Node, e.g. an SFTP `ls` of a missing folder, keep their original text, which may include paths): constructor errors are now `invalid opt.<key>: must be a non-empty string` (and `invalid opt.transportation: must be one of 'FTP', 'SFTP'`), `download`/`upload` type errors are `ftpDownload: invalid fpRemote: must be a non-empty string` (likewise `ftpUpload`, `fpLocal`), `ftpDownload: fpRemote is not a file`, `ftpDownload: can not get the size of file fpRemote`, `ftpUpload: fpLocal is not a file` and `ftpSyncToRemote: fdLocal is not a folder` replace the messages that quoted the path. Update code that compares these texts exactly.
* FTP: a remote path, `username` or `password` that contains a control character (`U+0000`–`U+001F`, `U+007F`) is rejected before anything is sent (see *Path and argument safety*). Until now a line break inside a value split the command and the server executed the extra part, and other control characters were sent as part of it. A value that only **ends** with a line break (e.g. a password read from a file with its newline) used to be trimmed and work; it is rejected now, so trim such values first.
* FTP `syncToRemote` rejects the whole sync (nothing is uploaded) when the path of any **local** file within `levelLimit` contains such a character (even if that file would not need uploading), and `syncToLocal`/`syncToRemote` fail when a remote folder within `levelLimit` (or a remote file to be downloaded) has such a name. A server that really uses such names (e.g. a `TAB` in a file name) can no longer be used with those files or folders.
* FTP `syncToRemote` with a non-string `fdRemote` now uploads into the folder it lists (it used to list that folder but upload into the current folder).
* SFTP: a remote path containing `NUL` is rejected before anything is sent (it used to end the session on OpenSSH).

Version 1.0.81:

* FTP `conn()` now waits for the server and **rejects** when it cannot connect (it used to resolve immediately and a connection error then crashed the process). SFTP `conn()` rejects with the fixed message above instead of the library error object.
* Operations that never timed out now do (SFTP `ls`, `stat`, `isFile`, `isFolder`, `mkdir`, `cwd`, `pwd`); FTP `stat`, `isFile`, `isFolder` **reject** on timeout or lost connection instead of resolving `false`; a timeout destroys the connection used. SFTP download timeouts now stop the transfer (it used to continue in the background).
* A connection closed by the server no longer makes FTP silently run later commands in the login directory (see *Connection lost* above). `quit()` on a connection that is already closed resolves `'ok'` without opening a new one; SFTP `quit()` now waits for the connection to close and rejects with `ftpQuit timeout[<timeLimit>]` if the server does not close it.
* SFTP `cwd()` used to ignore its argument and resolve the login directory (files were then written to the login directory and reported as success); `pwd()` used to reject with a `TypeError`.
* Absolute paths and paths with `..` or names starting with `.` are no longer rewritten to relative or other paths by `mkdir`, `upload` (FTP) and `syncToRemote` (they used to create or write files somewhere else). `syncToRemote` with a folder written as `sub` or `sub/` no longer uploads unchanged files again on every run.
* The SFTP library no longer prints connection messages to the console.


## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-ftp/global.html).
