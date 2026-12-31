// ==UserScript==
// @name         GeoFS Type11 Radar Track - Live Radar
// @version      2.11
// @description  Type11 Radar Track の後部レーダー席の画面に、実際に飛んでいる他プレイヤーの位置を映す。検索して選んだ機体の情報を、近くにいる同じアドオン入りの SAM Car / SAM Track へ送る。発射機は受信した目標の方向へ自動で向き、このアドオンを入れている人だけを狙ってミサイルを1発ずつ撃てる。命中された人は、やり直すまで自分の機体のエンジンと操縦が止まる（設定 HIT_EFFECT で無効にできる）。狙われた人にはロックオン警報とミサイル接近警報が出る（Extra Vehicles Add-on Loader と一緒に使う）
// @match        https://geo-fs.com/geofs.php*
// @match        https://*.geo-fs.com/geofs.php*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=geo-fs.com
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    /* ------------------------------------------------------------------ *
     *  ★ 設定
     * ------------------------------------------------------------------ */
    // 起動時の表示範囲(km)。下の RANGES のどれかにする
    const START_RANGE = 40;

    // true : 空中線を回していない間はレーダーがOFFになる（画面が消え、SAM への送信も止まる）
    // false: 空中線を格納していても常に映る
    const REQUIRE_ANTENNA = true;

    // 目標情報が届く距離(km)。レーダー車と SAM がこの距離より離れると送受信しない
    const LINK_KM = 20;

    // 目標情報を受け取る車両。id は Add-on Loader の一覧と同じ値にする
    //   name / url : ID以外での見分け方（表示名 / モデルのファイル名）
    //   state      : 車両の aircraft.json が発射機の角度を持っている場所（definition の中の名前）
    //   origin     : 発射機の旋回軸の位置（右, 前, 上）m
    //   az         : 左右に向ける限界(度)。180 = 全周
    //   elMax      : 上を向ける限界(度)。今の左右の角度(0〜180)によって変わる
    //   unlock     : (任意) 車両側の制御にある左右の制限。自動の間だけ外す。[元の文, 差し替える文]
    //   missile    : (任意) 撃てる車両だけ。単位は m。tubes = 発射管の左右の位置（この順に撃つ）, center = 仰角の軸から見た弾の中心[前, 上],
    //                turret / gun = 旋回軸 / 仰角の軸の位置[右, 前, 上], lid = 蓋の角度の値の名前, lidOpen = 開いたとみなす値
    //                lidControl = 蓋を動かす GeoFS の操作, tilt = (任意) 発射管が砲架に対して上を向いている角度(度)
    //   continuous : (任意) true なら左右の角度を180°で折り返さずに持つ
    //                （aircraft.json の multiplayerSync の wrap に左右の角度が無い車両用。ほかの人の画面で逆回りに見えるのを防ぐ）
    const SAM_LIST = [
        {
            id: "9121", name: /sam ?car/i, url: /samcar/i, state: "ssm", origin: [0, -1.5, 0.69], az: 180,
            unlock: ["a=c(a,-95,95);", "if(!Z)a=c(a,-95,95);"], continuous: true,
            missile: {
                tubes: [-0.8191, -0.2704, 0.279, 0.8277], center: [0.7059, 0.8093], tilt: 8.74,
                turret: [0, -1.5031, 0.474], gun: [0, -0.4623, 0.213], lid: "airbrakesPosition", lidOpen: 0.95, lidControl: "airbrakes"
            },
            elMax: (a) => Math.min(50, Math.max(37, 62 - 1.25 * a))
        },
        {
            id: "9125", name: /sam ?track/i, url: /type11launcher/i, state: "trk", origin: [0, -2.155, 1.21], az: 180,
            missile: {
                tubes: [-0.8191, -0.2704, 0.279, 0.8277], center: [0.82, 0.6929],
                turret: [0, -2.155, 1.0018], gun: [0, -0.4616, 0.213], lid: "l11Ld", lidOpen: 95, lidControl: "gear"
            },
            elMax: (a) => a < 115 ? 50 : a < 128 ? 50 - (a - 115) * 0.85 : a < 155 ? 39 : 39 + (a - 155) * 0.4
        }
    ];

    // true にすると、SAM Car / SAM Track が目標情報を受信した時に、発射機が自動で目標の方向を向く
    const AUTO_TURRET = true;

    // 距離に応じた仰角の補正。目標の方向より、遠いほど上を向ける
    //   minKm 以下で +0°、maxKm 以上で +maxDeg。その間は距離に比例する。maxDeg を 0 にすると補正しない
    const LOFT = { minKm: 0, maxKm: 20, maxDeg: 40 };

    // ミサイル。maxKm = 撃てる距離, maxSec = 飛べる時間, reloadSec = 全弾撃った後の再装填の時間
    const MISSILE = { maxKm: 40, maxSec: 90, reloadSec: 20 };

    // true : 自分の機体にミサイルが命中すると、エンジンと操縦が止まる（フライトをやり直すか、機体を乗り換えると直る）
    // false: 命中しても影響を受けない
    const HIT_EFFECT = true;
    const HIT_GRACE_SEC = 20;       // 直ってからこの時間は、命中しても影響を受けない

    // ミサイルを1発撃つキー（SAM Car / SAM Track）。"" で無効（画面のボタンでも撃てる）
    const FIRE_KEY = "l";

    // 自分が狙われた時の警報（ロックオン警報・ミサイル接近警報）。false で出さない
    const WARNING = true;
    const WARN_VOLUME = 0.5;        // 警報音の大きさ 0〜1。0 で音なし（GeoFSの消音にも従う）

    // フレア。key を押している間だけ出る。"" で無効
    //   maxKm     : ミサイルがこの距離より近い時だけ効く
    //   chance    : フレア1発ごとに、ミサイルがそれる確率（0.05 = 5%）。ミサイルから見たフレアの位置で変わる
    //               front = 自機の手前（後ろから撃たれた時）, side = 自機の左右, back = 自機の向こう側（前から撃たれた時）
    //   turnBonus : 機体を turnDeg 度以上傾けて旋回している間、確率をこの倍にする
    const FLARE = {
        key: "i", maxKm: 5, chance: { front: 0.1, side: 0.05, back: 0.015 }, turnBonus: 2, turnDeg: 45,
        everyMs: 200, lifeMs: 1500, size: 2.5, volume: 1,
        image: "https://oc135.github.io/test6/flare1.png.png", sound: "https://oc135.github.io/test/gunsound1.mp3"
    };

    // SAM に乗っている時に、発射機の自動／手動を切り替えるキー。"" で無効
    const TURRET_KEY = "u";

    // 表示範囲を順に切り替えるキー（レーダー席にいる時だけ有効）。"" で無効
    const RANGE_KEY = "u";

    /* ------------------------------------------------------------------ *
     *  車両モデル (type11radar4.glb) に合わせた定数
     *  モデル側の画面の形やテクスチャ配置を変えた時だけ直す
     * ------------------------------------------------------------------ */
    const SCREEN_NODE = "fcs";               // 画面を含むノード
    const SCREEN_MATERIAL = "screens";       // 画面のマテリアル名（旧エンジン用）
    const VEHICLE_NODES = ["fcs", "sweep", "radarArm"];   // これが全部あるモデルを Type11 とみなす
    const ATLAS = 2048;                      // 画面テクスチャの一辺(px)
    const W = 1000, H = 780;                 // そのうち「空域表示」が占める左上の範囲(px)
    const CX = 390, CY = 400, R = 339;       // PPIの中心と半径(px)。回転する光の筋と同じ位置
    // 画面の四隅（SCREEN_NODE のローカル座標）: 左上・右上・左下
    const QUAD = { tl: [-0.66, 2.552, 3.084], tr: [-0.26, 2.552, 3.084], bl: [-0.66, 2.243, 3.127] };

    const RANGES = [10, 20, 40, 80, 160, 320];
    const TRACK_KM = 330;                    // この距離より遠い機体は追尾しない
    const TRAIL_POINTS = 12;                 // 航跡の点の数
    const MAX_AGE_MS = 60000;                // 位置情報がこれより古い機体は消す
    const TICK_MS = 100, DRAW_MS = 250;

    /* ------------------------------------------------------------------ */

    const COL = {
        bg: "#020b0e", panel: "#0b1b20", line: "#1d4a4c", head: "#0d1c22",
        green: "#3ddc6e", dim: "#1f6b3c", cyan: "#4fb8dc", orange: "#f5a92e",
        text: "#d6e6e2", pick: "#ffe14d", foe: "#ff5a4a", faint: "#3b5f62", on: "#17423f"
    };
    const FONT = '"Noto Sans JP","Noto Sans CJK JP","Yu Gothic UI","Meiryo","Hiragino Sans",sans-serif';
    const log = (...a) => console.log("[Type11 Live Radar]", ...a);
    // GeoFSの画面下の通知欄に出す（動いているかどうかを目で確認できるように）
    const notify = (msg) => {
        log(msg);
        try { ui.notification.show("Type11 レーダー: " + msg); } catch (e) { /* 通知欄が未準備 */ }
    };
    const rad = Math.PI / 180;
    const mod360 = (x) => ((x % 360) + 360) % 360;
    const pad = (n, w) => String(Math.max(0, Math.round(n))).padStart(w, "0");

    const state = {
        range: RANGES.includes(START_RANGE) ? START_RANGE : 40,
        trail: true, airports: true, ground: true
    };
    let selected = null;        // 選んだ機体のユーザーID
    let plotted = [];           // 画面に描いた機影（クリックでの選択に使う）
    const tracks = new Map();   // ユーザーID -> 追尾情報
    let nextNo = 1;
    let lastSweep = null, lastAz = null, rotating = false, frame = 0, movedFrame = 0, lastFull = 0, lastTick = 0;

    /* ------------------------------------------------------------------ *
     *  自車（Type11）の取得
     * ------------------------------------------------------------------ */
    // GeoFSの新しい描画エンジン(v4)と古い描画エンジン(v3.9など)ではモデルの内部構造が違うので、両方に対応する
    function findNode(model, name) {
        if (model._nodesByName) {                                   // 新エンジン
            const n = model._nodesByName[name];
            return (n && n._runtimeNode) || null;
        }
        const old = model._runtime && model._runtime.nodesByName;   // 旧エンジン
        return (old && old[name]) || null;
    }

    function candidateModels(ac) {
        const list = [];
        const add = (w) => { if (w) list.push(w._model || w); };
        const parts = Object.values(ac.parts || {});
        parts.sort((a, b) => (b.name === "root") - (a.name === "root"));
        for (const p of parts) { add(p.object3d && p.object3d.model); add(p["3dmodel"]); }
        return list;
    }

    function getVehicle() {
        const ac = window.geofs && geofs.aircraft && geofs.aircraft.instance;
        if (!ac || !ac.parts || !ac.llaLocation) return null;
        for (const model of candidateModels(ac)) {
            if (VEHICLE_NODES.every(n => findNode(model, n))) return { ac, model, rn: findNode(model, SCREEN_NODE) };
        }
        return null;
    }

    function getScreenTexture(v) {
        // 新エンジン: 発光テクスチャがあり、法線マップが無いマテリアル
        for (const rp of v.rn.runtimePrimitives || []) {
            const m = rp.primitive && rp.primitive.material;
            if (m && m.emissiveTexture && !m.normalTexture) return m.emissiveTexture.texture || null;
        }
        // 旧エンジン: テクスチャは glTF の番号で並んでいる
        const all = v.model._rendererResources && v.model._rendererResources.textures;
        if (!all) return null;
        let index = 20;
        try {
            const mat = Object.values(v.model.gltf.materials).find(m => m.name === SCREEN_MATERIAL);
            index = mat.emissiveTexture.index;
        } catch (e) { /* glTF情報が解放済みなら既定の番号を使う */ }
        return all[index] || null;
    }

    // 画面ノードのローカル座標 -> ワールド座標
    function screenMatrix(v) {
        const M = Cesium.Matrix4, sg = v.model._sceneGraph;
        return sg ? M.multiply(sg._computedModelMatrix, v.rn._computedTransform, new M())
            : M.multiply(v.model._computedModelMatrix, v.rn.transformToRoot, new M());
    }

    /* ------------------------------------------------------------------ *
     *  他機の位置
     * ------------------------------------------------------------------ */
    function relative(from, lat, lon) {
        const p1 = from[0] * rad, p2 = lat * rad, dl = (lon - from[1]) * rad;
        const a = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
        const km = 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
        const brg = Math.atan2(Math.sin(dl) * Math.cos(p2),
            Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) / rad;
        return { km, brg: mod360(brg) };
    }

    // 遠方の機体は10秒ごとの地図用更新でしか届かず、lastUpdate に入らない。
    // GeoFSが受信したデータをここで控えておく（追加の通信はしない）
    const received = new WeakMap();     // ユーザー -> 最新の受信データ
    let updateHooked = false;
    function hookUpdates() {
        if (updateHooked || !multiplayer.User) return;
        updateHooked = true;
        const orig = multiplayer.User.prototype.update;
        multiplayer.User.prototype.update = function (data, fromMap) {
            if (data && data.co) received.set(this, data);
            try { receiveLink(this, data, fromMap); } catch (e) { /* 他人のデータの不備で止めない */ }
            return orig.apply(this, arguments);
        };
    }
    function latestData(u) {
        const a = u.lastUpdate, b = received.get(u);
        return a && b ? (b.ti > a.ti ? b : a) : a || b;
    }

    // 最後に届いた位置を、速度を使って現在時刻まで進める
    function currentPosition(u) {
        const d = latestData(u);
        if (!d || !Array.isArray(d.co) || !isFinite(d.co[0]) || !isFinite(d.co[1])) return null;
        const age = multiplayer.getServerTime() - d.ti;
        if (age > MAX_AGE_MS) return null;
        const t = Math.max(0, Math.min(age, 30000)) || 0;
        const ve = Array.isArray(d.ve) ? d.ve : [0, 0, 0];     // [緯度, 経度, 高度] 毎ミリ秒
        const lat = d.co[0] + (ve[0] || 0) * t, lon = d.co[1] + (ve[1] || 0) * t;
        return {
            lat, lon, alt: d.co[2] || 0,
            vn: (ve[0] || 0) * 1e3 * 111200,                    // 北向き m/s
            ve: (ve[1] || 0) * 1e3 * 111200 * Math.cos(lat * rad),
            kt: (d.st && d.st.as) || 0,
            gr: !!(d.st && d.st.gr)
        };
    }

    // st.gr はプレイヤーではギアの状態なので、接地の判定に使うのは実機交通(ADS-B)だけ
    function isOnGround(p, traffic, km) {
        if (traffic && p.gr) return true;
        if (p.kt >= 40) return false;
        let h;
        try { h = geofs.api.getFastTerrainElevation([p.lat, p.lon, 0]); } catch (e) { /* 地形未読込 */ }
        return typeof h === "number" && isFinite(h) && p.alt - h < (km < 40 ? 40 : 150);   // 遠方は地形が粗いので余裕を持たせる
    }

    // swept(方位) が true を返した機体だけ、画面上の位置を更新する
    function updateTracks(own, now, swept) {
        const users = (window.multiplayer && multiplayer.users) || {};
        for (const id of tracks.keys()) if (!users[id]) tracks.delete(id);

        for (const id in users) {
            const u = users[id];
            const p = currentPosition(u);
            const rel = p && relative(own, p.lat, p.lon);
            if (!rel || rel.km > TRACK_KM) { tracks.delete(id); continue; }
            if (!swept(rel.brg)) continue;

            let t = tracks.get(id);
            if (!t) {
                t = { no: nextNo, trail: [], trailAt: 0 };
                nextNo = nextNo >= 99 ? 1 : nextNo + 1;
                tracks.set(id, t);
            }
            if (now - t.trailAt > 4500) {
                if (t.p) t.trail.push([t.p.lat, t.p.lon]);
                if (t.trail.length > TRAIL_POINTS) t.trail.shift();
                t.trailAt = now;
            }
            t.p = p;
            t.at = now;
            t.traffic = !!u.isTraffic;
            t.onGround = isOnGround(p, t.traffic, rel.km);
            t.name = String(u.callsign || "").trim();
        }
    }

    (function countFrames() { frame++; requestAnimationFrame(countFrames); })();

    // 光の筋は、レーダーが回っている間だけ表示する（車両側の設定では、空中線を上げただけで出るため）
    let sweepModel = null, sweepNode = null;
    function showSweep() {
        const model = activeModel;
        if (!model || !REQUIRE_ANTENNA) return;
        try {
            if (sweepModel !== model) { sweepModel = model; sweepNode = model.getNode("sweep"); }
            if (sweepNode && sweepNode.show !== rotating) sweepNode.show = rotating;
        } catch (e) { /* 読み込み中 */ }
    }

    function radarTick(v, now) {
        const val = geofs.animation.values;
        const up = val.r11On > 0.5;
        const sweep = mod360(val.r11Sw || 0);           // 空中線が向いている真方位
        const prev = lastSweep === null ? sweep : lastSweep;
        const step = mod360(sweep - prev);
        lastSweep = sweep;

        // 回っているかどうかは車体の向きを除いた空中線の角度で見る
        const az = val.r11Az || 0;
        // 処理落ちで画面が止まっただけの時に「停止」と誤判定しないよう、経過時間でなくフレーム数で数える
        if (!up) rotating = false;
        else if (lastAz !== null && az !== lastAz) { rotating = true; movedFrame = frame; }
        else if (!geofs.pause && frame - movedFrame > 5) rotating = false;
        lastAz = az;

        const own = v.ac.llaLocation;
        if (rotating) {
            // 処理落ちで間が空いた時は、その間に1周したとみなして全機を更新する
            if (now - lastTick > 2500) updateTracks(own, now, () => true);
            else if (step > 0 && step < 180) updateTracks(own, now, (b) => mod360(b - prev) <= step);
        } else if (REQUIRE_ANTENNA) {
            tracks.clear();
        } else if (now - lastFull > 1000) {
            lastFull = now;
            updateTracks(own, now, () => true);
        }
        lastTick = now;
        return { up, sweep };
    }

    /* ------------------------------------------------------------------ *
     *  画面の描画
     * ------------------------------------------------------------------ */
    const cv = document.createElement("canvas");
    cv.width = W; cv.height = H;
    const g = cv.getContext("2d");

    // 右側のボタン（描画とクリック判定の両方で使う）
    const PX = 764, PW = 224;
    const buttons = [];
    RANGES.forEach((r, i) => buttons.push({
        x: PX + 10 + (i % 3) * 69, y: 96 + Math.floor(i / 3) * 44, w: 64, h: 38, text: String(r), size: 23,
        lit: () => state.range === r, act: () => { state.range = r; }, frame: true
    }));
    [["空港", "airports"], ["航跡", "trail"], ["地上", "ground"]].forEach(([text, key], i) => buttons.push({
        x: PX + 10 + i * 69, y: 188, w: 64, h: 34, text, size: 20,
        lit: () => state[key], act: () => { state[key] = !state[key]; }
    }));

    function text(s, x, y, size, color, align) {
        g.font = "600 " + size + "px " + FONT;
        g.fillStyle = color;
        g.textAlign = align || "left";
        g.fillText(s, x, y);
    }
    function box(x, y, w, h, stroke, fill, r) {
        g.beginPath();
        g.roundRect ? g.roundRect(x, y, w, h, r || 0) : g.rect(x, y, w, h);
        if (fill) { g.fillStyle = fill; g.fill(); }
        if (stroke) { g.strokeStyle = stroke; g.lineWidth = 2; g.stroke(); }
    }
    function toXY(km, brg) {
        const r = km / state.range * R;
        return [CX + r * Math.sin(brg * rad), CY - r * Math.cos(brg * rad)];
    }

    function drawScope() {
        g.fillStyle = "#02130f";
        g.beginPath(); g.arc(CX, CY, R, 0, 7); g.fill();
        g.lineWidth = 2;
        for (let i = 1; i <= 4; i++) {
            g.strokeStyle = i === 4 ? COL.green : COL.dim;
            g.beginPath(); g.arc(CX, CY, R * i / 4, 0, 7); g.stroke();
        }
        g.strokeStyle = COL.dim;
        g.beginPath();
        g.moveTo(CX - R, CY); g.lineTo(CX + R, CY); g.moveTo(CX, CY - R); g.lineTo(CX, CY + R);
        g.stroke();
        g.strokeStyle = COL.green;
        g.beginPath();
        for (let a = 0; a < 360; a += 10) {
            const l = a % 30 ? 10 : 20, s = Math.sin(a * rad), c = Math.cos(a * rad);
            g.moveTo(CX + R * s, CY - R * c); g.lineTo(CX + (R - l) * s, CY - (R - l) * c);
        }
        g.stroke();
        for (let a = 0; a < 360; a += 30) {
            text(pad(a, 3), CX + (R + 19) * Math.sin(a * rad), CY - (R + 15) * Math.cos(a * rad) + 6, 17, COL.green, "center");
        }
        for (let i = 1; i < 4; i++) text(String(state.range * i / 4), CX + 5, CY - R * i / 4 + 20, 17, COL.green);
    }

    let airportCache = { key: "", list: [] };
    function nearbyAirports(own) {
        const key = own[0].toFixed(1) + "," + own[1].toFixed(1) + "," + state.range;
        if (airportCache.key !== key) {
            const all = geofs.mainAirportList || {}, list = [];
            for (const id in all) {
                if (Math.abs(all[id][0] - own[0]) > 4) continue;
                const rel = relative(own, all[id][0], all[id][1]);
                if (rel.km < state.range * 1.2) list.push([id, all[id][0], all[id][1], rel.km]);
            }
            list.sort((a, b) => a[3] - b[3]);
            airportCache = { key, list: list.slice(0, 40) };
        }
        return airportCache.list;
    }

    function drawTargets(own, now) {
        const list = [];
        for (const [id, t] of tracks) {
            const rel = relative(own, t.p.lat, t.p.lon);
            if (rel.km > state.range || (t.onGround && !state.ground && id !== selected)) continue;
            list.push({ id, t, km: rel.km, brg: rel.brg, xy: toXY(rel.km, rel.brg) });
        }
        // 選んだ機体を先頭にして、ラベルと一覧に必ず出るようにする
        // 次に、撃てる相手を優先する
        list.forEach(x => { x.sel = x.id === selected; x.foe = canShoot(x.id, x.t.p.lat, x.t.p.lon); });
        list.sort((a, b) => b.sel - a.sel || b.foe - a.foe || a.km - b.km);
        plotted = list;

        g.save();
        g.beginPath(); g.arc(CX, CY, R - 1, 0, 7); g.clip();

        if (state.airports) {
            nearbyAirports(own).forEach(([id, lat, lon], i) => {
                const rel = relative(own, lat, lon);
                if (rel.km > state.range) return;
                const [x, y] = toXY(rel.km, rel.brg);
                g.strokeStyle = COL.faint; g.lineWidth = 2;
                g.beginPath(); g.moveTo(x - 6, y); g.lineTo(x + 6, y); g.moveTo(x, y - 6); g.lineTo(x, y + 6); g.stroke();
                if (i < 14) text(id, x + 8, y - 5, 14, COL.faint);
            });
        }

        const used = list.map(({ xy }) => [xy[0] - 9, xy[1] - 9, 18, 18]);
        const hits = (a) => used.some(b => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]);

        const inScope = ([bx, by, bw, bh]) => [[bx, by], [bx + bw, by], [bx, by + bh], [bx + bw, by + bh]]
            .every(([px, py]) => Math.hypot(px - CX, py - CY) < R);

        list.forEach(({ t, sel, foe, xy: [x, y] }, i) => {
            const color = foe ? COL.foe : sel ? COL.pick : t.traffic ? COL.orange : t.onGround ? COL.green : COL.cyan;
            // 光の筋が通った直後が一番明るく、次に通るまで少しずつ暗くなる
            const fade = rotating && !sel ? Math.max(0.4, 1 - (now - t.at) / 10000) : 1;

            if (state.trail && !t.onGround) {
                g.fillStyle = color;
                t.trail.forEach(([lat, lon], k) => {
                    const rel = relative(own, lat, lon);
                    const [tx, ty] = toXY(rel.km, rel.brg);
                    g.globalAlpha = fade * 0.6 * (k + 1) / t.trail.length;
                    g.beginPath(); g.arc(tx, ty, 2.5, 0, 7); g.fill();
                });
            }
            g.globalAlpha = fade;
            g.strokeStyle = color; g.lineWidth = 2.5;

            // 速度ベクトル: 60秒後の位置（長さは制限）
            const len = Math.hypot(t.p.vn, t.p.ve);
            if (len > 3 && !t.onGround) {
                const px = Math.max(16, Math.min(70, len * 60 / 1000 / state.range * R)) / len;
                const ex = t.p.ve * px, ey = -t.p.vn * px, k = 8 / Math.hypot(ex, ey);
                g.beginPath(); g.moveTo(x + ex * k, y + ey * k); g.lineTo(x + ex, y + ey); g.stroke();
            }
            g.beginPath();
            g.moveTo(x, y - 8); g.lineTo(x + 8, y); g.lineTo(x, y + 8); g.lineTo(x - 8, y); g.closePath();
            g.stroke();

            if (sel) { g.strokeStyle = COL.pick; g.strokeRect(x - 15, y - 15, 30, 30); }

            if (i < 20) {
                const l1 = pad(t.no, 2) + " " + Array.from(t.name).slice(0, 12).join("");
                const l2 = pad(t.p.alt * 3.28084 / 100, 3) + " " + Math.round(t.p.kt) + "kt";
                g.font = "600 18px " + FONT;
                const w = Math.max(g.measureText(l1).width, g.measureText(l2).width), h = 38;
                const gap = sel ? 20 : 12;
                const spots = [[gap, 4], [gap, -h - 4], [-w - gap, 4], [-w - gap, -h - 4]]
                    .map(([dx, dy]) => [x + dx, y + dy, w, h]).filter(b => !hits(b));
                const spot = spots.find(inScope) || spots[0];
                if (spot) {
                    used.push(spot);
                    text(l1, spot[0], spot[1] + 16, 18, color);
                    text(l2, spot[0], spot[1] + 35, 18, color);
                }
            }
            g.globalAlpha = 1;
        });
        g.restore();

        g.fillStyle = COL.text;
        g.beginPath(); g.arc(CX, CY, 6, 0, 7); g.fill();
        return list;
    }

    function drawPanels(list, radar) {
        box(PX, 57, PW, 176, COL.line, COL.panel);
        text("表示範囲 km", PX + 12, 84, 20, COL.cyan);
        for (const b of buttons) {
            const lit = b.lit();
            box(b.x, b.y, b.w, b.h, lit && b.frame ? COL.green : COL.line, lit ? COL.on : COL.bg, 3);
            text(b.text, b.x + b.w / 2, b.y + b.h / 2 + b.size * 0.36, b.size, lit ? COL.text : COL.faint, "center");
        }

        box(PX, 245, PW, 340, COL.line, COL.panel);
        text("一覧", PX + 12, 272, 20, COL.cyan);
        text("方位", PX + 110, 272, 17, COL.faint, "right");
        text("距離", PX + 160, 272, 17, COL.faint, "right");
        text("高度", PX + 212, 272, 17, COL.faint, "right");
        list.slice(0, 6).forEach(({ t, sel, foe, km, brg }, i) => {
            const y = 305 + i * 32, ink = foe ? COL.foe : COL.text;
            if (sel) box(PX + 6, y - 23, PW - 12, 30, COL.pick, null, 3);
            text(pad(t.no, 2), PX + 14, y, 21, foe ? COL.foe : sel ? COL.pick : t.traffic ? COL.orange : t.onGround ? COL.green : COL.cyan);
            text(pad(Math.round(brg) % 360, 3), PX + 110, y, 21, ink, "right");
            text(km < 10 ? km.toFixed(1) : String(Math.round(km)), PX + 160, y, 21, ink, "right");
            text(pad(t.p.alt * 3.28084 / 100, 3), PX + 212, y, 21, ink, "right");
        });
        if (!list.length) text("探知なし", PX + PW / 2, 340, 21, COL.faint, "center");
        g.strokeStyle = COL.line; g.beginPath(); g.moveTo(PX + 10, 481); g.lineTo(PX + PW - 10, 481); g.stroke();
        const w = window.weather || {};
        [["探知数", list.length + " 機"],
         ["風向", pad(mod360(w.currentWindDirection || 0), 3)],
         ["風速", pad(w.currentWindSpeedMs || 0, 2) + " m/s"]].forEach(([k, val], i) => {
            text(k, PX + 14, 508 + i * 30, 19, COL.cyan);
            text(val, PX + 212, 508 + i * 30, 19, COL.text, "right");
        });

        box(PX, 597, PW, 166, COL.line, COL.panel);
        text("状態", PX + 12, 624, 20, COL.cyan);
        const v = geofs.animation.values, online = !!multiplayer.started;
        const cars = nearby(samCars, geofs.aircraft.instance.llaLocation).length;
        [["レーダー", rotating ? "捜索" : radar.up ? "停止" : v.r11El > 0.5 ? "展開中" : "格納", rotating],
         ["通信", online ? "正常" : "切", online],
         ["SAM", !cars ? "なし" : sendingTarget() ? "送信" : "待機", !!(cars && sendingTarget())]].forEach(([k, val, ok], i) => {
            const y = 636 + i * 42, c = ok ? COL.green : COL.orange;
            text(k, PX + 14, y + 24, 20, COL.text);
            box(PX + 130, y, 84, 33, c, COL.bg, 3);
            text(val, PX + 172, y + 24, 20, c, "center");
        });
    }

    function drawOff(radar) {
        plotted = [];
        g.fillStyle = "#000"; g.fillRect(0, 0, W, H);
        text("OFF", W / 2, 370, 90, COL.dim, "center");
        const raising = !radar.up && geofs.animation.values.r11El > 0.5;
        text(raising ? "空中線 移動中" : radar.up ? "Z で空中線を回すと ON" : "X で空中線を展開、Z で回すと ON", W / 2, 440, 28, COL.faint, "center");
    }

    function draw(v, radar, now) {
        g.globalAlpha = 1;
        g.fillStyle = COL.bg; g.fillRect(0, 0, W, H);
        if (REQUIRE_ANTENNA && !rotating) { drawOff(radar); return; }
        g.fillStyle = COL.head; g.fillRect(0, 0, W, 40);
        text("空域表示", 16, 29, 23, COL.text);
        text("実況", 200, 29, 23, COL.green);
        text("北上 " + state.range + "km", W - 16, 29, 23, COL.cyan, "right");
        drawScope();
        const list = drawTargets(v.ac.llaLocation, now);
        drawPanels(list, radar);
    }

    // 画面テクスチャの「空域表示」の部分だけを書き換える
    function upload(tex) {
        const k = tex.width / ATLAS;
        let src = cv;
        if (k !== 1) {      // テクスチャが縮小されて読み込まれた場合
            src = upload.tmp || (upload.tmp = document.createElement("canvas"));
            src.width = Math.round(W * k); src.height = Math.round(H * k);
            src.getContext("2d").drawImage(cv, 0, 0, src.width, src.height);
        }
        tex.copyFrom({ source: src, xOffset: 0, yOffset: 0 });
        tex.generateMipmap();
    }

    /* ------------------------------------------------------------------ *
     *  操作: 画面のボタンや機影をクリック / キー
     * ------------------------------------------------------------------ */
    function cameraNear(v) {
        const c = geofs.camera && geofs.camera.lla, a = v.ac.llaLocation;
        if (!c) return true;
        return relative(a, c[0], c[1]).km < 0.03 && Math.abs(c[2] - a[2]) < 30;
    }

    // ウィンドウ座標 -> 画面上のピクセル座標（画面の外なら null）
    function screenPixel(v, ev) {
        const C = window.Cesium, scene = geofs.api.viewer.scene, rect = scene.canvas.getBoundingClientRect();
        // 描画領域がCSSで拡大されていても合うように、Cesium側の座標へ直す
        const px = new C.Cartesian2(
            (ev.clientX - rect.left) * scene.canvas.clientWidth / rect.width,
            (ev.clientY - rect.top) * scene.canvas.clientHeight / rect.height);
        const ray = scene.camera.getPickRay(px);
        if (!ray) return null;
        const M = C.Matrix4, V = C.Cartesian3;
        const inv = M.inverse(screenMatrix(v), new M());
        const o = M.multiplyByPoint(inv, ray.origin, new V());
        const d = M.multiplyByPointAsVector(inv, ray.direction, new V());
        const tl = new V(...QUAD.tl);
        const ex = V.subtract(new V(...QUAD.tr), tl, new V()), ey = V.subtract(new V(...QUAD.bl), tl, new V());
        const n = V.cross(ex, ey, new V());
        const t = V.dot(V.subtract(tl, o, new V()), n) / V.dot(d, n);
        if (!(t > 0) || t * V.magnitude(d) > 3) return null;    // 3m以内から見ている時だけ
        const hit = V.subtract(V.add(o, V.multiplyByScalar(d, t, new V()), new V()), tl, new V());
        const x = V.dot(hit, ex) / V.dot(ex, ex) * W, y = V.dot(hit, ey) / V.dot(ey, ey) * H;
        return x >= 0 && y >= 0 && x <= W && y <= H ? [x, y] : null;
    }

    let down = null;
    document.addEventListener("pointerdown", (e) => { down = [e.clientX, e.clientY]; }, true);
    document.addEventListener("pointerup", (e) => {
        if (!down || e.button || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
        if (e.target.closest && e.target.closest("button, a, input, .geofs-ui-bottom, .geofs-list, .control-pad")) return;
        try {
            const v = getVehicle();
            const p = v && screenPixel(v, e);
            const b = p && buttons.find(q => p[0] >= q.x - 3 && p[0] <= q.x + q.w + 3 && p[1] >= q.y - 3 && p[1] <= q.y + q.h + 3);
            if (b) { b.act(); lastDraw = 0; return; }
            // 機影のクリックで選択／解除
            const hit = p && plotted.map(q => ({ q, d: Math.hypot(q.xy[0] - p[0], q.xy[1] - p[1]) })).sort((m, n) => m.d - n.d)[0];
            if (hit && hit.d < 22) select(selected === hit.q.id ? null : hit.q.id);
        } catch (err) { log("クリック判定エラー", err); }
    }, true);

    document.addEventListener("keydown", (e) => {
        if (!RANGE_KEY || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
        if (e.key.toLowerCase() !== RANGE_KEY.toLowerCase()) return;
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) return;
        if (!/^FireControl/.test(geofs.camera && geofs.camera.currentModeName) || !getVehicle()) return;
        state.range = RANGES[(RANGES.indexOf(state.range) + 1) % RANGES.length];
        lastDraw = 0;
    });

    /* ------------------------------------------------------------------ *
     *  メインループ
     * ------------------------------------------------------------------ */
    // うまく動かない時の診断。後部席にいるのに車両が見つからない時に自動で出る（Alt+Shift+U でも出せる）
    function diagnose() {
        const out = [], put = (k, f) => { let x; try { x = f(); } catch (e) { x = "エラー: " + e.message; } out.push(k + ": " + x); };
        const ac = geofs.aircraft.instance;
        put("アドオン", () => "2.11" + " 被弾の影響=" + HIT_EFFECT);
        put("GeoFS", () => geofs.version + " / Cesium " + Cesium.VERSION + " / " + location.host + location.pathname + location.search);
        put("ブラウザ", () => navigator.userAgent);
        put("機体", () => ac.aircraftRecord.name + " / ID " + ac.aircraftRecord.id + " / " + ac.fullPath);
        put("カメラ", () => geofs.camera.currentModeName);
        put("パーツ", () => Object.keys(ac.parts).join(","));
        put("rootモデル", () => JSON.stringify(ac.parts.root.gltf2model || ac.parts.root.model));
        const models = candidateModels(ac);
        put("モデル数", () => models.length);
        models.slice(0, 3).forEach((m, i) => {
            put("モデル" + i, () => "ready=" + m.ready + " 新=" + !!m._nodesByName + " 旧=" + !!m._runtime + " 項目=" + Object.keys(m).slice(0, 40).join(","));
            put("ノード" + i, () => Object.keys(m._nodesByName || (m._runtime && m._runtime.nodesByName) || {}).slice(0, 30).join(","));
        });
        put("リンク", () => "送信フック=" + sendHooked + " 送信中=" + JSON.stringify(outgoing) + " 導入者=" + [...members.keys()].filter(isMember).length + " SAM=" + samCars.size + " レーダー=" + radars.size + " 自分を狙う車両=" + lockers.size);
        put("発射機", () => aimText + " 自動=" + autoTurret + " 車両=" + ((samOf(ac) || {}).id || "対象外") + " 角度=" + JSON.stringify(samOf(ac) ? ac.definition[samOf(ac).state] || null : null));
        put("車両の検出", () => !!getVehicle());
        put("画面テクスチャ", () => { const v = getVehicle(), t = v && getScreenTexture(v); return t ? t.width + "x" + t.height : "なし"; });
        return out.join("\n");
    }
    function showDiagnosis() {
        const old = document.getElementById("type11-radar-diag");
        if (old) old.remove();
        const box = document.createElement("div");
        box.id = "type11-radar-diag";
        box.style.cssText = "position:fixed;left:50%;top:60px;transform:translateX(-50%);z-index:99999;width:min(640px,90vw);padding:12px;background:#0b1b20;color:#d6e6e2;border:2px solid #f5a92e;border-radius:6px;font:13px sans-serif;";
        const title = document.createElement("div");
        title.textContent = "Type11 レーダー: 診断結果（この内容をコピーして送ってください）";
        const area = document.createElement("textarea");
        area.readOnly = true;
        area.value = diagnose();
        area.style.cssText = "width:100%;height:220px;margin:8px 0;box-sizing:border-box;background:#020b0e;color:#d6e6e2;font:12px monospace;";
        const mk = (label, fn) => {
            const b = document.createElement("button");
            b.textContent = label;
            b.style.cssText = "margin-right:8px;padding:6px 14px;cursor:pointer;";
            b.onclick = fn;
            return b;
        };
        box.append(title, area,
            mk("コピー", () => { area.select(); document.execCommand("copy"); }),
            mk("閉じる", () => box.remove()));
        document.body.appendChild(box);
        console.log("[Type11 Live Radar] 診断\n" + area.value);
    }
    document.addEventListener("keydown", (e) => {
        if (e.altKey && e.shiftKey && e.code === "KeyU") showDiagnosis();
    });
    /* ------------------------------------------------------------------ *
     *  データリンク: レーダー車 -> 近くの SAM（SAM Car / SAM Track）
     *  GeoFSが約1秒ごとに送っている自分の状態(st)に、t11 という項目を足して送る。
     *  GeoFSのサーバーはそれを周りのプレイヤーへそのまま中継する。通信の回数は増えない。
     *    レーダー車: { v:1, k:"r", t:{ i:ID, n:名前, a:機体名, p:[緯度,経度,高度m], w:[毎ミリ秒の変化], s:速度kt, m:時刻 } }
     *    SAM       : { v:1, k:"s", a:受信中の目標ID, f:[発射の情報] }
     *    その他    : { v:1, k:"p" }
     *  どれにも x:1 と e:(命中の影響を受ける設定なら1) が付く。x は「このアドオン(2.5以降)を入れている」という印で、ミサイルはこの印がある相手にしか撃てない
     * ------------------------------------------------------------------ */
    const LINK_LIFE_MS = 8000;          // この時間データが来なければ途絶とみなす
    let outgoing = null;
    const samCars = new Map();          // SAM のユーザーID -> { at, ack }
    const members = new Map();          // このアドオンを入れている人のユーザーID -> { at: 最後に印が届いた時刻, effect: 命中の影響を受ける設定か }
    const MEMBER_LIFE_MS = 35000;       // 遠くの人の印は約10秒ごとにしか届かない
    const isMember = (id) => Date.now() - ((members.get(String(id)) || {}).at || 0) < MEMBER_LIFE_MS;
    const takesHit = (id) => isMember(id) && members.get(String(id)).effect;
    const sendingTarget = () => !!outgoing && outgoing.k === "r";
    const radars = new Map();           // レーダー車のユーザーID -> { at, target }

    const userName = (u) => String(u.callsign || (u.lastUpdate && u.lastUpdate.cs) || "").trim() || "(名前なし)";
    function aircraftName(u) {
        const d = latestData(u), info = d && geofs.aircraftList && geofs.aircraftList[d.ac];
        const n = (info && info.name) || u.aircraftName;
        return !n || n === "unknown" ? "機種不明" : String(n);
    }

    let sendHooked = false;
    function hookSend() {
        if (sendHooked) return;
        const isUpdate = (url) => /\/update(\?|$)/.test(String(url));
        if (geofs.ajax && geofs.ajax.post) {
            const orig = geofs.ajax.post;
            geofs.ajax.post = function (url, data) {
                if (outgoing && isUpdate(url) && data && data.st) data.st.t11 = withFlare(outgoing);
                return orig.apply(this, arguments);
            };
        } else if (window.$ && $.ajaxPrefilter) {
            $.ajaxPrefilter((o) => {
                if (!outgoing || !isUpdate(o.url) || typeof o.data !== "string") return;
                try { const d = JSON.parse(o.data); if (d.st) { d.st.t11 = withFlare(outgoing); o.data = JSON.stringify(d); } } catch (e) { /* JSONでなければ触らない */ }
            });
        } else return;
        sendHooked = true;
    }

    // 他のプレイヤーから届くデータなので、形を確かめてから使う
    const numbers = (a, n) => Array.isArray(a) && a.length === n && a.every(x => typeof x === "number" && isFinite(x));
    const linkTimes = new WeakMap();    // ユーザー -> 最後に使ったデータの時刻
    function receiveLink(user, data, fromMap) {
        const m = data && data.st && data.st.t11, id = String(user.id);
        if ((!m || m.v !== 1) && fromMap) return;
        if (!m || m.v !== 1) { samCars.delete(id); radars.delete(id); members.delete(id); lockers.delete(id); return; }
        if (!(linkTimes.get(user) >= data.ti)) { linkTimes.set(user, data.ti); noteLock(id, m); receiveFlare(id, m); }      // 古いデータの再受信では変えない
        if (m.x === 1) members.set(id, { at: Date.now(), effect: m.e === 1 });
        if (m.k !== "s") samCars.delete(id);
        if (m.k !== "r") radars.delete(id);
        const last = samCars.get(id) || radars.get(id);
        if (last && last.ti >= data.ti) return;         // 古いデータの再受信
        if (m.k === "s") {
            samCars.set(id, { at: Date.now(), ti: data.ti, ack: String(m.a || "") });
            if (m.f) receiveShots(id, data, m.f);
        } else if (m.k === "r" && m.t && numbers(m.t.p, 3) && numbers(m.t.w, 3) && isFinite(m.t.m)
            && Math.abs(m.t.p[0]) <= 90 && Math.abs(m.t.p[1]) <= 180) {
            radars.set(id, { at: Date.now(), ti: data.ti, target: {
                id: String(m.t.i).slice(0, 24), name: String(m.t.n || "").slice(0, 24), aircraft: String(m.t.a || "").slice(0, 40),
                p: m.t.p, w: m.t.w, kt: Number(m.t.s) || 0, time: Number(m.t.m)
            } });
        }
    }

    // 送受信の相手を、近い順に返す
    function nearby(map, own) {
        const list = [];
        for (const [id, info] of map) {
            const u = multiplayer.users && multiplayer.users[id], p = u && currentPosition(u);
            if (!p || Date.now() - info.at > LINK_LIFE_MS) { map.delete(id); continue; }
            const km = relative(own, p.lat, p.lon).km;
            if (km <= LINK_KM) list.push({ id, user: u, info, km });
        }
        return list.sort((a, b) => a.km - b.km);
    }

    // 今ミサイルで撃てる相手か: このアドオンを入れていて、射程内にいる（味方の SAM は除く）
    // 射程は近くの SAM Car / SAM Track から測る。いなければ自分の位置から測る
    let shooterCache = { at: 0, list: [] };
    function canShoot(id, lat, lon) {
        if (!isMember(id) || samCars.has(id)) return false;
        const now = Date.now(), own = geofs.aircraft.instance.llaLocation;
        if (now - shooterCache.at > 500) {
            const armed = nearby(samCars, own).map(c => ({ d: latestData(c.user), p: currentPosition(c.user) }))
                .filter(c => c.p && SAM_LIST.some(x => x.missile && x.id === String(c.d.ac)));
            shooterCache = { at: now, list: armed.length ? armed.map(c => [c.p.lat, c.p.lon]) : [own] };
        }
        return shooterCache.list.some(q => relative(q, lat, lon).km <= MISSILE.maxKm);
    }

    // レーダー車が送る内容を作る。レーダーが回っていて、選んだ機体を探知している間だけ
    function buildTarget() {
        const u = selected && tracks.has(selected) && multiplayer.users[selected];
        const p = u && currentPosition(u);
        if (!p || (REQUIRE_ANTENNA && !rotating)) return null;
        const w = latestData(u).ve;
        return { v: 1, x: 1, e: +HIT_EFFECT, k: "r", t: {
            i: selected, n: userName(u).slice(0, 24), a: aircraftName(u).slice(0, 40),
            p: [+p.lat.toFixed(6), +p.lon.toFixed(6), Math.round(p.alt)], w: numbers((w || []).slice(0, 3), 3) ? w.slice(0, 3) : [0, 0, 0],
            s: Math.round(p.kt), m: Math.round(multiplayer.getServerTime())
        } };
    }

    /* ------------------------------------------------------------------ *
     *  SAM 側: 届いた目標情報の表示
     * ------------------------------------------------------------------ */
    function el(tag, props, ...children) {
        const e = Object.assign(document.createElement(tag), props || {});
        e.append(...children);
        return e;
    }

    // 乗っている車両が SAM なら、その設定(SAM_LIST の1つ)を返す
    function samOf(ac) {
        const rec = ac && ac.aircraftRecord;
        if (!rec) return null;
        const root = ac.parts && ac.parts.root;
        const url = String((root && ((root.gltf2model && root.gltf2model.url) || root.model)) || "");
        return SAM_LIST.find(x => x.id === String(rec.id)) || SAM_LIST.find(x => x.name.test(rec.name || "") || x.url.test(url)) || null;
    }

    let hud = null, hudTarget = null;
    function buildHud() {
        const css = "position:fixed;z-index:60;pointer-events:none;color:#d6e6e2;font-family:" + FONT.replace(/"/g, "'") + ";";
        const line = () => el("div", { style: "display:flex;justify-content:space-between;gap:14px;" });
        hud = {
            box: el("div", { style: css + "left:16px;top:60px;width:250px;padding:10px 12px;background:rgba(11,27,32,.88);border:1px solid #1d4a4c;border-radius:6px;font-size:14px;line-height:1.7;" }),
            title: el("div", { style: "font-weight:600;" }),
            name: el("div", { style: "font-size:17px;font-weight:600;overflow-wrap:anywhere;" }),
            rows: ["方位", "距離", "高度", "速度", "仰角", "発射機"].map(k => { const d = line(), val = el("span"); d.append(el("span", { textContent: k, style: "color:#4fb8dc;" }), val); return { d, val }; }),
            mark: el("div", { style: css + "display:none;transform:translate(-50%,-22px);text-align:center;font-size:13px;font-weight:600;color:#f5a92e;text-shadow:0 0 3px #000,0 0 3px #000;white-space:nowrap;" }),
            markText: el("div"),
            arm: el("div", { style: "display:none;margin-top:8px;padding-top:8px;border-top:1px solid #1d4a4c;" }),
            armCount: el("span"), armText: el("div", { style: "font-weight:600;" }),
            armButton: el("button", { type: "button", textContent: "発射" + (FIRE_KEY ? " [" + FIRE_KEY.toUpperCase() + "]" : ""),
                style: "pointer-events:auto;cursor:pointer;padding:4px 14px;border:1px solid #f5a92e;border-radius:4px;background:#3a1d12;color:#ffd9a0;font:600 14px sans-serif;" })
        };
        hud.armButton.addEventListener("click", () => { hud.armButton.blur(); requestFire(); });
        hud.arm.append(el("div", { style: "display:flex;justify-content:space-between;align-items:center;" }, hud.armCount, hud.armButton), hud.armText);
        hud.mark.append(el("div", { style: "width:40px;height:40px;margin:0 auto 2px;border:2px solid #f5a92e;box-sizing:border-box;" }), hud.markText);
        hud.box.append(hud.title, hud.name, ...hud.rows.map(x => x.d), hud.arm);
        document.body.append(hud.box, hud.mark);
        (function follow() {
            try { aimTurret(); } catch (e) { if (!aimFailed) { aimFailed = true; console.error("[Type11 Live Radar] 発射機", e); } }
            try { placeMark(); } catch (e) { hud.mark.style.display = "none"; }
            requestAnimationFrame(follow);
        })();
    }

    function predicted(t) {
        const age = Math.max(0, Math.min(multiplayer.getServerTime() - t.time, 15000));
        return t.p.map((x, i) => x + t.w[i] * age);
    }

    // 目標の方向に四角い枠を重ねる
    function placeMark() {
        if (!hudTarget) { hud.mark.style.display = "none"; return; }
        const C = Cesium, scene = geofs.api.viewer.scene, [lat, lon, alt] = predicted(hudTarget);
        const pos = C.Cartesian3.fromDegrees(lon, lat, alt), cam = scene.camera;
        const front = C.Cartesian3.dot(C.Cartesian3.subtract(pos, cam.positionWC, new C.Cartesian3()), cam.directionWC) > 0;
        const project = C.SceneTransforms.worldToWindowCoordinates || C.SceneTransforms.wgs84ToWindowCoordinates;
        const q = front && project(scene, pos), rect = scene.canvas.getBoundingClientRect();
        const kx = rect.width / scene.canvas.clientWidth, ky = rect.height / scene.canvas.clientHeight;
        const ok = q && q.x > 0 && q.y > 0 && q.x < scene.canvas.clientWidth && q.y < scene.canvas.clientHeight;
        hud.mark.style.display = ok ? "" : "none";
        if (ok) { hud.mark.style.left = rect.left + q.x * kx + "px"; hud.mark.style.top = rect.top + q.y * ky + "px"; }
    }

    /* ------------------------------------------------------------------ *
     *  SAM 側: 発射機を目標へ向ける
     *  車両(aircraft.json)の制御は、ACCES(Z) がONの間は発射機をその角度で固定する。
     *  自動の間だけ ACCES をONにして、固定されている角度(a = 左右, e = 仰角)を目標へ少しずつ動かす。
     *  旋回の速さと動く範囲は、車両側の設定と同じにしてある
     * ------------------------------------------------------------------ */
    const TURRET_SPEED = 45, EL_MIN = -3;       // 度/秒, 度（どの車両も同じ）
    const half = (x) => x - 360 * Math.round(x / 360);      // -180〜180 にそろえる
    const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
    let autoTurret = AUTO_TURRET, engaged = null, aimFailed = false, aimedAt = 0, aimText = "";

    function releaseTurret() {
        if (!engaged) return;
        const acc = window.controls && controls.accessories;
        if (acc && acc.target > 0) acc.target = engaged.lock;       // 自動にする前の状態へ戻す
        engaged.ang.a = half(engaged.ang.a || 0);                   // 何周も回っていた分を戻さないようにする
        engaged = null;
    }

    const loftOf = (meters) => LOFT.maxDeg * clamp((meters / 1000 - LOFT.minKm) / (LOFT.maxKm - LOFT.minKm), 0, 1);     // 距離の補正(度)

    // 発射機を向ける角度を、車体から見た値(右が+、上が+)で返す。車体の傾きも計算に入れる
    //   az, el : 距離の補正を足した向き / direct : 補正なしで目標を向く仰角
    // 返す el は砲架の仰角。発射管が砲架より上を向いている車両では、その分(tilt)を引く
    function aimAngles(ac, sam, [lat, lon, alt]) {
        const C = Cesium, own = ac.llaLocation, tilt = (sam.missile && sam.missile.tilt) || 0;
        const toLocal = C.Matrix4.inverseTransformation(
            C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(own[1], own[0], own[2])), new C.Matrix4());
        const d = C.Matrix4.multiplyByPoint(toLocal, C.Cartesian3.fromDegrees(lon, lat, alt), new C.Cartesian3());   // 東, 北, 上 (m)
        const toBody = (x, y, z) => {
            const v = ac.object3d.getWorldFrame().map((axis, i) => axis[0] * x + axis[1] * y + axis[2] * z - sam.origin[i]);
            return { az: Math.atan2(v[0], v[1]) / rad, el: Math.atan2(v[2], Math.hypot(v[0], v[1])) / rad - tilt };
        };
        const flat = Math.hypot(d.x, d.y) || 1e-6, dist = Math.hypot(flat, d.z);
        const loft = loftOf(dist);
        const up = Math.atan2(d.z, flat), raised = Math.max(up, Math.min(up + loft * rad, 89 * rad));
        const k = dist * Math.cos(raised) / flat;
        const want = toBody(d.x * k, d.y * k, dist * Math.sin(raised));
        want.direct = toBody(d.x, d.y, d.z).el;
        return want;
    }

    // 車両側の制御(animations の function は文字列)から、左右の制限を外す
    function unlockTurret(ac, sam) {
        if (!sam.unlock) return;
        const [from, to] = sam.unlock;
        for (const part of Object.values(ac.parts || {})) for (const a of part.animations || []) {
            if (typeof a.function === "string" && a.function.includes(from) && !a.function.includes(to)) a.function = a.function.replace(from, to);
        }
    }

    // 毎フレーム呼ばれる
    function aimTurret() {
        const ac = geofs.aircraft && geofs.aircraft.instance, acc = window.controls && controls.accessories;
        const sam = samOf(ac), ang = sam && ac.definition && ac.definition[sam.state];
        const fl = typeof flight === "undefined" ? {} : flight;
        const replay = (fl.recorder && fl.recorder.playing) || (fl.sharing && fl.sharing.on);
        if (engaged && engaged.ang !== ang) releaseTurret();        // 車両を乗り換えた
        if (!hudTarget || !ang || !acc || replay) { releaseTurret(); aimText = ""; return; }
        if (engaged && !(acc.target > 0)) { releaseTurret(); autoTurret = false; }   // 自動の途中で Z が押された
        if (!autoTurret) { releaseTurret(); aimText = "手動" + (TURRET_KEY ? "（" + TURRET_KEY.toUpperCase() + " で自動）" : ""); return; }

        const now = performance.now();
        if (!engaged) {
            unlockTurret(ac, sam);
            engaged = { ang, lock: acc.target > 0 ? acc.target : 0 };
            aimedAt = now;
        }
        acc.target = 1;
        const dt = Math.min((now - aimedAt) / 1000, 0.1);
        aimedAt = now;
        if (geofs.pause) return;

        const want = aimAngles(ac, sam, predicted(hudTarget)), cur = ang.a || 0;
        const outside = Math.abs(want.az) > sam.az;
        // 真後ろ付近では、左右の端を行ったり来たりしないように今向いている側を使う
        const side = Math.abs(want.az) > 170 && cur ? Math.sign(cur) : Math.sign(want.az);
        const az = outside ? side * sam.az : want.az;
        const elMax = sam.elMax(Math.abs(half(cur))), el = clamp(want.el, EL_MIN, elMax);
        // 全周回る発射機は近い方へ、左右に限界がある発射機は限界をまたがない方へ回す
        const step = TURRET_SPEED * dt, turn = clamp(sam.az < 180 ? az - cur : half(az - cur), -step, step);
        ang.a = sam.az < 180 || (sam.continuous && Math.abs(cur) < 1440) ? cur + turn : half(cur + turn);
        if (typeof ang.U === "number") ang.U += turn;           // 回った量の合計（GeoFSの録画・再生用）
        ang.e = (ang.e || 0) + clamp(el - (ang.e || 0), -step, step);

        // 発射機カメラでは、発射機と一緒に視線も回す
        const cam = geofs.camera && geofs.camera.currentDefinition, look = cam && cam.turretLink && cam.orientations;
        if (look) { look.current[0] += turn; if (look.last) look.last[0] += turn; }

        const left = Math.hypot(half(az - ang.a), el - ang.e);
        aimText = outside && Math.abs(want.az) > sam.az + 1 ? "範囲外（車体を" + (side > 0 ? "右" : "左") + "へ）"
            : left >= 1 ? "自動 - 旋回中"
            : want.direct > elMax + 1 ? "範囲外（高すぎ）" : want.el < EL_MIN - 1 ? "範囲外（低すぎ）"
            : "自動 - 指向中";
        // 仰角の補正。発射機の上限に当たって足しきれない時は「上限」と出す
        if (LOFT.maxDeg > 0 && left < 1 && /指向中/.test(aimText)) {
            aimText = "指向中 補正+" + Math.max(0, Math.round(el - want.direct)) + "°" + (want.el > elMax + 0.5 ? "(上限)" : "");
        }
    }

    document.addEventListener("keydown", (e) => {
        if (!TURRET_KEY || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.key.toLowerCase() !== TURRET_KEY.toLowerCase()) return;
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) return;
        if (!window.geofs || !geofs.aircraft || !samOf(geofs.aircraft.instance)) return;
        autoTurret = !autoTurret;
        if (!autoTurret) releaseTurret();
    });

    /* ------------------------------------------------------------------ *
     *  ミサイル（SAM Car / SAM Track）
     *  ・発射した人の画面で飛び方を計算し、発射の情報(位置・向き・目標)だけを st.t11.f で周りへ送る。
     *    同じアドオンを入れた人の画面では、それを受けて同じ計算で飛ばす
     *  ・撃てる相手は、このアドオンを入れている人だけ
     *  ・命中の影響は、命中された本人のアドオンが自分の機体に対してだけ起こす（HIT_EFFECT）。
     *    撃った側から相手の機体を操作することはない
     * ------------------------------------------------------------------ */
    const V3m = {
        add: (a, b, k) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k],
        sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
        dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
        cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
        len: (a) => Math.hypot(a[0], a[1], a[2]),
        unit: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
    };
    const cart = (v) => new Cesium.Cartesian3(v[0], v[1], v[2]);
    const ecef = (lat, lon, alt) => { const c = Cesium.Cartesian3.fromDegrees(lon, lat, alt); return [c.x, c.y, c.z]; };
    function enuAxes(lat, lon) {            // 東, 北, 上
        const sa = Math.sin(lat * rad), ca = Math.cos(lat * rad), so = Math.sin(lon * rad), co = Math.cos(lon * rad);
        return [[-so, co, 0], [-sa * co, -sa * so, ca], [ca * co, ca * so, sa]];
    }
    const fromEnu = (ax, v) => [0, 1, 2].map(k => ax[0][k] * v[0] + ax[1][k] * v[1] + ax[2][k] * v[2]);

    // モデルの向き: 弾頭 = +X, 上 = +Z（Cesiumの座標）
    function poseMatrix(pos, dir, up) {
        const side = V3m.unit(V3m.cross(up, dir)), top = V3m.cross(dir, side);
        return new Cesium.Matrix4(dir[0], side[0], top[0], pos[0], dir[1], side[1], top[1], pos[1], dir[2], side[2], top[2], pos[2], 0, 0, 0, 1);
    }

    let missileUrl = "";
    async function loadMissile() {
        if (!missileUrl) {
            const bin = Uint8Array.from(atob(MISSILE_GLB), c => c.charCodeAt(0));
            missileUrl = URL.createObjectURL(new Blob([bin], { type: "model/gltf-binary" }));
        }
        const scene = geofs.api.viewer.scene;
        const opt = { url: missileUrl, scene, show: false, incrementallyLoadTextures: false, environmentMapOptions: { enabled: false } };
        const model = Cesium.Model.fromGltfAsync ? await Cesium.Model.fromGltfAsync(opt) : Cesium.Model.fromGltf(opt);
        return scene.primitives.add(model);
    }
    function dropModel(model) { try { if (model) geofs.api.viewer.scene.primitives.remove(model); } catch (e) { /* 片付け済み */ } }

    /* ---- 煙と爆発 ---- */
    const puffs = [];
    let puffLayer = null;
    const puffImages = {};
    function puffImage(kind) {
        if (puffImages[kind]) return puffImages[kind];
        const c = document.createElement("canvas"), x = c.getContext("2d");
        c.width = c.height = 64;
        const r = x.createRadialGradient(32, 32, 2, 32, 32, 31);
        (kind === "fire" ? [[0, "rgba(255,255,235,1)"], [0.3, "rgba(255,205,90,.95)"], [0.65, "rgba(255,110,20,.55)"], [1, "rgba(120,30,0,0)"]]
            : [[0, "rgba(235,235,235,.75)"], [0.5, "rgba(215,215,215,.4)"], [1, "rgba(200,200,200,0)"]]).forEach(([o, col]) => r.addColorStop(o, col));
        x.fillStyle = r; x.fillRect(0, 0, 64, 64);
        return (puffImages[kind] = c);
    }
    function puff(kind, pos, from, to, life, alpha) {
        const scene = geofs.api.viewer.scene;
        if (!puffLayer || (puffLayer.isDestroyed && puffLayer.isDestroyed())) { puffLayer = scene.primitives.add(new Cesium.BillboardCollection({ scene })); puffs.length = 0; }
        while (puffs.length > 700) puffLayer.remove(puffs.shift().b);
        const b = puffLayer.add({ position: cart(pos), sizeInMeters: true, width: from, height: from, color: new Cesium.Color(1, 1, 1, alpha) });
        b.setImage("t11-" + kind, puffImage(kind));       // 同じ名前なら画像は1枚だけ登録される
        puffs.push({ b, age: 0, from, to, life, alpha });
    }
    function updatePuffs(dt) {
        for (let i = puffs.length - 1; i >= 0; i--) {
            const p = puffs[i], k = (p.age += dt) / p.life;
            if (k >= 1) { puffLayer.remove(p.b); puffs.splice(i, 1); continue; }
            p.b.width = p.b.height = p.from + (p.to - p.from) * Math.sqrt(k);
            p.b.color = new Cesium.Color(1, 1, 1, p.alpha * (1 - k));
        }
    }
    function explode(pos) {
        puff("fire", pos, 10, 90, 1.3, 1);
        for (let i = 0; i < 9; i++) {
            const o = [0, 1, 2].map(() => (Math.random() - 0.5) * 36);
            if (i < 4) puff("fire", V3m.add(pos, o, 0.6), 6, 45, 0.7 + Math.random() * 0.6, 0.9);
            puff("smoke", V3m.add(pos, o, 1), 12, 60 + Math.random() * 40, 6 + Math.random() * 3, 0.8);
        }
    }

    /* ---- 飛翔 ---- */
    const flights = [];
    // 目標の今の位置(ECEF)と速度(ECEF, m/s)
    function targetNow(m) {
        const t = m.target, me = m.atMe;
        let lla = null, vel = [0, 0, 0];
        if (me) {
            const ac = geofs.aircraft.instance;
            lla = ac.llaLocation;
            if (ac.rigidBody && numbers(ac.rigidBody.v_linearVelocity, 3)) vel = ac.rigidBody.v_linearVelocity;
        } else {
            const u = multiplayer.users && multiplayer.users[t.id], p = u && currentPosition(u);
            if (p) {
                const d = latestData(u), shown = u.model && u.currentInterpolatedCoord;     // 画面に描かれている位置を優先
                lla = shown && isFinite(shown[0]) && isFinite(shown[1]) ? shown : [p.lat, p.lon, p.alt];
                vel = [p.ve, p.vn, ((d.ve && d.ve[2]) || 0) * 1000];
            } else {
                lla = predicted(t);
                vel = [t.w[1] * 1e3 * 111200 * Math.cos(lla[0] * rad), t.w[0] * 1e3 * 111200, t.w[2] * 1e3];
            }
        }
        return { pos: ecef(lla[0], lla[1], lla[2]), vel: fromEnu(enuAxes(lla[0], lla[1]), vel) };
    }

    const missileSpeed = (t) => t < 3.5 ? 40 + 246 * t : Math.max(500, 900 - (t - 3.5) * 8);

    function stepMissile(m, dt) {
        const T = m.decoy ? decoyNow(m.decoy, dt) : targetNow(m), v = missileSpeed(m.t);
        const dist = V3m.len(V3m.sub(T.pos, m.pos));
        const aim = V3m.unit(V3m.sub(V3m.add(T.pos, T.vel, Math.min(dist / Math.max(v, 300), 12)), m.pos));
        // 発射機と同じ補正で、遠いうちは目標より上を向いて弧を描く
        const up = V3m.unit(m.pos), el = Math.asin(clamp(V3m.dot(aim, up), -1, 1));
        const el2 = Math.max(el, Math.min(el + loftOf(dist) * rad, 80 * rad));
        const flat = V3m.unit(V3m.add(aim, up, -Math.sin(el)));
        const want = el2 > el ? V3m.add(flat.map(x => x * Math.cos(el2)), up, Math.sin(el2)) : aim;
        if (m.t > 0.4) {
            const rate = (35 + 325 * clamp((3000 - dist) / 3000, 0, 1)) * rad * dt;
            const ang = Math.acos(clamp(V3m.dot(m.dir, want), -1, 1));
            if (ang <= rate) m.dir = V3m.unit(want);
            else {
                const s = V3m.unit(V3m.add(want, m.dir, -V3m.dot(m.dir, want)));
                m.dir = V3m.unit(V3m.add(m.dir.map(x => x * Math.cos(rate)), s, Math.sin(rate)));
            }
        }
        const from = m.pos;
        m.pos = V3m.add(from, m.dir, v * dt);
        m.t += dt;

        // この1歩の間に目標へ一番近づいた距離
        const rel = V3m.sub(T.pos, from), along = clamp(V3m.dot(rel, m.dir), 0, v * dt);
        const near = V3m.len(V3m.sub(rel, m.dir.map(x => x * along)));
        m.dist = near;
        if (near < 25 || (m.best < 60 && near > m.best)) return finishMissile(m, !m.decoy, T.pos);
        m.best = Math.min(m.best, near);
        if (m.t > MISSILE.maxSec) return finishMissile(m, false, m.pos);

        for (let gap = V3m.len(V3m.sub(m.pos, m.puffAt)); gap >= 22; gap -= 22) {
            m.puffAt = V3m.add(m.puffAt, V3m.unit(V3m.sub(m.pos, m.puffAt)), 22);
            puff("smoke", V3m.add(m.puffAt, m.dir, -2), 3, 14, 5, 0.7);
        }
    }

    function finishMissile(m, hit, pos) {
        m.done = true;
        explode(pos);
        dropModel(m.model); m.model = null;
        if (m.mark) m.mark.remove();
        if (m.own) { endedShots.push({ key: m.key, hit, target: m.target }); if (endedShots.length > 12) endedShots.shift(); }
        if (m.own) shotText = { text: m.decoy ? "フレアで回避されました - " + m.target.name : hit ? "命中 - " + m.target.name + (takesHit(m.target.id) ? "（エンジン停止・操縦不能）" : "（相手は影響を受けない設定か古い版）") : "外れました", until: performance.now() + 6000, hit };
        else if (hit && m.atMe) takeHit(m.from);
    }

    function startFlight(pos, dir, target, model, own) {
        // atMe: 自分が狙われている（飛んでくる間に自分のIDが変わっても追えるよう、最初に決める）
        const m = { pos, dir, target, model, own, atMe: !own && !!target.id && target.id === String(multiplayer.myId || ""), t: 0, best: Infinity, dist: Infinity, puffAt: pos, done: false };
        if (own) {
            m.mark = el("div", { style: "position:fixed;z-index:60;pointer-events:none;display:none;transform:translate(-50%,-50%);color:#ff6b5a;font:600 12px sans-serif;text-shadow:0 0 3px #000,0 0 3px #000;white-space:nowrap;" });
            document.body.appendChild(m.mark);
        }
        flights.push(m);
        for (let i = 0; i < 5; i++) puff("smoke", V3m.add(pos, dir, -1.5 - i * 0.7), 1.5, 6 + i, 2.5, 0.8);
        if (!model) loadMissile().then(x => { if (m.done) dropModel(x); else m.model = x; }).catch(e => log("ミサイルのモデルを読めません", e));
        startMissileLoop();
        return m;
    }

    // 他の人が撃ったミサイル。届いたデータなので、形と範囲を確かめてから使う
    const seenShots = new Set();
    function receiveShots(id, data, list) {
        if (!Array.isArray(list) || !window.geofs || !geofs.aircraft || !geofs.aircraft.instance) return;
        for (const f of list.slice(0, 4)) {
            const key = id + ":" + (f && f.n);
            if (!f || !isFinite(f.n) || seenShots.has(key)) continue;
            if (!numbers(f.o, 3) || !numbers(f.d, 2) || !numbers(f.p, 3) || !numbers(f.w, 3) || !isFinite(f.m)) continue;
            if (Math.abs(f.o[0] - data.co[0]) > 0.02 || Math.abs(f.o[1] - data.co[1]) > 0.03 || Math.abs(f.o[2] - data.co[2]) > 200) continue;
            if (Math.abs(multiplayer.getServerTime() - f.m) > 12000 || flights.length >= 12) continue;
            if (String(f.i) !== String(multiplayer.myId || "") && !isMember(f.i)) continue;     // 狙えるのは導入者だけ
            if (relative(geofs.aircraft.instance.llaLocation, f.o[0], f.o[1]).km > 100) continue;
            seenShots.add(key);
            if (seenShots.size > 300) seenShots.delete(seenShots.values().next().value);
            const b = f.d[0] * rad, e = f.d[1] * rad;
            const dir = fromEnu(enuAxes(f.o[0], f.o[1]), [Math.cos(e) * Math.sin(b), Math.cos(e) * Math.cos(b), Math.sin(e)]);
            const shot = startFlight(ecef(f.o[0], f.o[1], f.o[2]), dir, { id: String(f.i).slice(0, 24), name: "", p: f.p, w: f.w, time: f.m }, null, false);
            shot.from = String(data.cs || "").trim().slice(0, 24) || "(名前なし)"; shot.key = String(f.n);
        }
    }

    /* ------------------------------------------------------------------ *
     *  フレア（GeoFS Independent Flare Addon の画像・音・間隔をそのまま使う）
     *    ・キーを押している間、FLARE.everyMs ごとに1発出る
     *    ・ミサイルがそれるかどうかは、狙われた本人のアドオンだけが決め、結果を周りへ知らせる（t11.j）
     *    ・元のフレア用アドオンも動いている時は、絵と音はそちらに任せる
     * ------------------------------------------------------------------ */
    let flaring = false, flareAt = -1e9, flareSound = null, evadedUntil = 0, lastFlare = null;
    const flareUsers = new Map();       // フレアを出しているほかの人 -> 最後に届いた時刻
    const evaded = [];                  // 自分がかわしたミサイル { key, until }
    const endedShots = [];              // 自分が撃って飛び終えたミサイル（後から「回避された」と届くことがある）
    const otherFlareAddon = () => !!window.__independentFlareAddon__;

    function drawFlare(lla) {
        const list = geofs.api.viewer.entities;
        const e = list.add({
            position: Cesium.Cartesian3.fromDegrees(lla[1], lla[0], lla[2]),
            billboard: { image: FLARE.image, sizeInMeters: true, width: FLARE.size, height: FLARE.size, verticalOrigin: Cesium.VerticalOrigin.CENTER }
        });
        setTimeout(() => { try { list.remove(e); } catch (x) { /* 画面が作り直された */ } }, FLARE.lifeMs);
    }

    function setFlaring(on) {
        if (flaring === on) return;
        flaring = on;
        try {
            if (on && !otherFlareAddon() && FLARE.volume > 0 && !(geofs.preferences && geofs.preferences.sound === false)) {
                if (!flareSound) { flareSound = new Audio(FLARE.sound); flareSound.loop = true; }
                flareSound.volume = clamp(FLARE.volume, 0, 1);
                flareSound.currentTime = 0;
                flareSound.play().catch(() => { });
            } else if (flareSound) flareSound.pause();
        } catch (e) { /* 音が出せない環境 */ }
    }

    // ミサイル m をフレアへ向かわせる
    function lure(m) {
        const T = targetNow(m);
        m.decoy = { pos: T.pos, vel: T.vel };
        m.best = Infinity;
    }

    // フレアは急に減速しながら落ちていく
    function decoyNow(d, dt) {
        const slow = Math.exp(-dt / 0.8);
        d.vel = V3m.add(d.vel.map(x => x * slow), V3m.unit(d.pos), -9.8 * dt);
        d.pos = V3m.add(d.pos, d.vel, dt);
        return d;
    }

    // ミサイルから見て、フレアが自機の手前(front)・左右(side)・向こう側(back)のどこにあるか
    //   flare / missile: 自機から見たフレアとミサイルの位置
    function flareSide(flare, missile) {
        if (V3m.len(flare) < 5) return "side";              // ほぼ止まっていて、フレアが自機に重なっている
        const c = V3m.dot(V3m.unit(flare), V3m.unit(missile));
        return c > Math.SQRT1_2 ? "front" : c < -Math.SQRT1_2 ? "back" : "side";       // 境目は45度と135度
    }

    // フレア1発ごとに、近づいているミサイルがそれるかを決める。flare = フレアの位置
    function tryEvade(flare) {
        const ac = geofs.aircraft.instance, roll = Math.abs(half((ac.htr && ac.htr[2]) || 0));
        const bonus = roll >= FLARE.turnDeg ? FLARE.turnBonus : 1;
        for (const m of flights) {
            if (!m.atMe || m.done || m.decoy) continue;
            const own = targetNow(m).pos, toMissile = V3m.sub(m.pos, own), dist = V3m.len(toMissile);
            if (dist > FLARE.maxKm * 1000 || dist < 200) continue;
            if (Math.random() >= FLARE.chance[flareSide(V3m.sub(flare, own), toMissile)] * bonus) continue;
            lure(m);
            evaded.push({ key: m.key, until: Date.now() + 15000 });
            evadedUntil = performance.now() + 3000;
        }
    }

    setInterval(() => {
        try {
            if (!window.geofs || geofs.pause || !geofs.aircraft || !geofs.aircraft.instance || !geofs.aircraft.instance.llaLocation) return;
            const own = geofs.aircraft.instance.llaLocation;
            if (lastFlare) { tryEvade(lastFlare); lastFlare = null; }       // 1つ前に出したフレア（もう自機から離れている）で判定する
            if (flaring) {
                flareAt = Date.now();
                if (!otherFlareAddon()) drawFlare(own);
                lastFlare = ecef(own[0], own[1], own[2]);
            }
            for (const [id, at] of flareUsers) {
                const u = multiplayer.users[id], p = u && currentPosition(u);
                if (!p || Date.now() - at > 1500) { flareUsers.delete(id); continue; }
                if (relative(own, p.lat, p.lon).km > 60) continue;
                const c = u.model && u.currentInterpolatedCoord;
                drawFlare(c && isFinite(c[0]) && isFinite(c[1]) ? c : [p.lat, p.lon, p.alt]);
            }
        } catch (e) { if (!flareFailed) { flareFailed = true; console.error("[Type11 Live Radar] フレア", e); } }
    }, FLARE.everyMs);
    let flareFailed = false;

    // 送信データに足す情報。l: フレアを出している, j: かわしたミサイル
    function withFlare(t) {
        while (evaded.length && evaded[0].until < Date.now()) evaded.shift();
        const l = Date.now() - flareAt < 1000;
        return l || evaded.length ? Object.assign({}, t, l ? { l: 1 } : {}, evaded.length ? { j: evaded.slice(-6).map(x => x.key) } : {}) : t;
    }

    // ほかの人から届いた、フレアと回避の情報
    function receiveFlare(id, m) {
        if (m.l === 1) flareUsers.set(id, Date.now()); else flareUsers.delete(id);
        if (!Array.isArray(m.j)) return;
        const fromTarget = (t) => t.id === id || !(multiplayer.users && multiplayer.users[t.id]);      // 狙われた本人からの知らせだけを使う
        for (const key of m.j.slice(0, 6)) {
            if (typeof key !== "string") continue;
            for (const f of flights) if (f.key === key && !f.atMe && !f.done && !f.decoy && fromTarget(f.target)) lure(f);
            const e = endedShots.find(x => x.key === key && x.hit && fromTarget(x.target));
            if (e) { e.hit = false; shotText = { text: "フレアで回避されました - " + e.target.name, until: performance.now() + 6000, hit: false }; }
        }
    }

    const isFlareKey = (e) => !!FLARE.key && (e.key.toLowerCase() === FLARE.key.toLowerCase() || e.code === "Key" + FLARE.key.toUpperCase());
    window.addEventListener("keydown", (e) => {
        if (!e.key || e.repeat || e.ctrlKey || e.altKey || e.metaKey || !isFlareKey(e)) return;
        if (e.target && (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable)) return;
        if (window.geofs && geofs.aircraft && geofs.aircraft.instance) setFlaring(true);
    }, true);
    window.addEventListener("keyup", (e) => { if (e.key && isFlareKey(e)) setFlaring(false); }, true);
    window.addEventListener("blur", () => setFlaring(false), true);

    /* ---- 命中された側: 自分の機体のエンジンと操縦を止める ---- */
    let damage = null, graceUntil = 0, damageHooked = false, damageBox = null;

    function hookDamage() {
        if (damageHooked || !window.controls || !controls.update || !controls.reset) return;
        damageHooked = true;
        const update = controls.update, reset = controls.reset;
        controls.update = function () {
            const r = update.apply(this, arguments);
            if (damage) try { applyDamage(); } catch (e) { log("被弾の処理エラー", e); }
            return r;
        };
        // フライトのやり直しや場所の移動では、GeoFSが必ずこれを呼ぶ
        controls.reset = function () { repair(); return reset.apply(this, arguments); };
    }

    function takeHit(from) {
        if (!HIT_EFFECT) { notify(from + " のミサイルが命中しました（影響を受けない設定です）"); return; }
        if (damage || performance.now() < graceUntil) { notify(from + " のミサイルが命中しました（影響なし）"); return; }
        hookDamage();
        if (!damageHooked) { notify(from + " のミサイルが命中しました（このGeoFSでは操縦を止められませんでした）"); return; }
        damage = { def: geofs.aircraft.instance.definition };
        if (!damageBox) {
            damageBox = el("div", { style: "position:fixed;z-index:61;left:50%;top:110px;transform:translateX(-50%);pointer-events:none;padding:10px 18px;border:2px solid #ff5a4a;border-radius:6px;background:rgba(40,8,6,.88);color:#ffd6d0;font:600 16px sans-serif;text-align:center;line-height:1.6;" });
            document.body.appendChild(damageBox);
        }
        damageBox.replaceChildren(el("div", { textContent: "被弾 - エンジン停止・操縦不能" }), el("div", { style: "font-size:13px;", textContent: from + " のミサイルが命中しました。R キーでやり直すと直ります" }));
        damageBox.style.display = "";
        applyDamage();
    }

    // 毎フレーム、GeoFSが入力を読んだ直後に呼ばれる
    function applyDamage() {
        const ac = geofs.aircraft.instance;
        if (ac.definition !== damage.def) { repair(); return; }         // 機体を乗り換えた
        if (window.flight && flight.recorder && flight.recorder.playing) return;
        if (geofs.autopilot && geofs.autopilot.on) geofs.autopilot.turnOff();
        if (ac.engine && ac.engine.on) {
            const stop = ac.stopEngines || ac.stopEngine;
            if (stop) stop.call(ac); else ac.engine.on = false;
        }
        ["master", "masterLeft", "masterRight", "pitch", "rawPitch", "roll", "yaw", "steering"].forEach(k => { if (k in controls) controls[k] = 0; });
        for (const k in controls) if (/^(throttle|reverse)(Left|Right|\d+)?$/.test(k) && typeof controls[k] === "number") controls[k] = 0;
    }

    function repair() {
        if (!damage) return;
        damage = null;
        graceUntil = performance.now() + HIT_GRACE_SEC * 1000;
        if (damageBox) damageBox.style.display = "none";
        ["master", "masterLeft", "masterRight"].forEach(k => { if (k in controls) controls[k] = 1; });
        // やり直しの処理が終わってから、エンジンが止まったままなら始動する
        setTimeout(() => {
            const ac = geofs.aircraft.instance, start = ac.startEngines || ac.startEngine;
            if (!damage && ac.engine && !ac.engine.on && start) start.call(ac);
        }, 1500);
    }

    /* ---- 発射機側 ---- */
    let arms = null;            // { ang, loaded:[...], models:[...], wait, lastShot, reloadAt }
    let shotText = null, shotNo = Math.floor(Date.now() / 100) % 1e8;
    const recentShots = [];     // 周りへ知らせる発射 { f, until }

    // 発射管 i の中のミサイルの位置と向き(ECEF)
    function tubePose(ac, conf, ang, i) {
        const e = (ang.e || 0) * rad, a = (ang.a || 0) * rad;
        const turn = (v) => {       // 仰角 -> 砲塔の旋回
            const y = v[1] * Math.cos(e) - v[2] * Math.sin(e), z = v[1] * Math.sin(e) + v[2] * Math.cos(e);
            return [v[0], y, z];
        };
        const yaw = (v) => [v[0] * Math.cos(a) + v[1] * Math.sin(a), -v[0] * Math.sin(a) + v[1] * Math.cos(a), v[2]];
        const F = ac.object3d.getWorldFrame(), lla = ac.llaLocation, ax = enuAxes(lla[0], lla[1]);
        const world = (v) => fromEnu(ax, [0, 1, 2].map(k => F[0][k] * v[0] + F[1][k] * v[1] + F[2][k] * v[2]));
        const t = (conf.tilt || 0) * rad;
        const g = turn([conf.tubes[i], conf.center[0], conf.center[1]]);
        const body = V3m.add(yaw(V3m.add(g, conf.gun, 1)), conf.turret, 1);
        return { pos: V3m.add(ecef(lla[0], lla[1], lla[2]), world(body), 1), dir: world(yaw(turn([0, Math.cos(t), Math.sin(t)]))), up: world(yaw(turn([0, -Math.sin(t), Math.cos(t)]))) };
    }

    const missileCar = () => {
        const ac = window.geofs && geofs.aircraft && geofs.aircraft.instance, sam = samOf(ac), ang = sam && sam.missile && ac.definition && ac.definition[sam.state];
        return ang ? { ac, sam, conf: sam.missile, ang } : null;
    };

    function openLids(conf) {
        const g = window.controls && controls[conf.lidControl];
        if (!g || g.target === 1) return;
        const set = controls.setters && controls.setters[{ gear: "setGear", airbrakes: "setAirbrakesUp" }[conf.lidControl]];
        if (set) set.set();
        if (conf.lidControl === "airbrakes" && g.target !== 1) {       // setAirbrakesUp が無い版
            g.target = 1; g.armed = 0;
            if (controls.setPartAnimationDelta) controls.setPartAnimationDelta(g);
        } else if (!set) g.target = 1;
    }

    // 今撃てるか。wait: 待てば撃てる / no: 撃てない / null: 撃てる
    function fireBlock(car, now) {
        if (!arms.loaded.some(Boolean)) return { no: "再装填中 " + Math.max(1, Math.ceil((arms.reloadAt - now) / 1000)) + "秒" };
        if (!hudTarget) return { no: "目標なし" };
        if (!isMember(hudTarget.id)) return { no: "相手がアドオン未導入のため撃てません" };
        const p = predicted(hudTarget), km = relative(car.ac.llaLocation, p[0], p[1]).km;
        if (km > MISSILE.maxKm) return { no: "射程外（" + MISSILE.maxKm + "kmまで）" };
        const want = aimAngles(car.ac, car.sam, p), elMax = car.sam.elMax(Math.abs(half(car.ang.a || 0)));
        const off = Math.hypot(half(want.az - (car.ang.a || 0)), clamp(want.el, EL_MIN, elMax) - (car.ang.e || 0));
        if (off > (autoTurret ? 3 : 45)) return autoTurret ? { wait: "発射機を旋回中" } : { no: "発射機が目標を向いていません" };
        if ((geofs.animation.values[car.conf.lid] || 0) < car.conf.lidOpen) return { wait: "蓋を開放中", lid: true };
        if (now - arms.lastShot < 700) return { wait: "次弾準備" };
        return null;
    }

    function requestFire() {
        const car = missileCar(), now = performance.now();
        if (!car || !arms) return;
        const b = fireBlock(car, now);
        if (b && b.no) { shotText = { text: b.no, until: now + 3000 }; return; }
        arms.wait = now + 15000;
    }

    function fire(car, now) {
        const i = arms.loaded.indexOf(true), pose = tubePose(car.ac, car.conf, car.ang, i), t = hudTarget;
        arms.loaded[i] = false; arms.lastShot = now; arms.wait = 0;
        if (!arms.loaded.some(Boolean)) arms.reloadAt = now + MISSILE.reloadSec * 1000;
        const model = arms.models[i]; arms.models[i] = null;
        const shot = startFlight(pose.pos, pose.dir, Object.assign({}, t), model && typeof model !== "string" ? model : null, true);

        const c = Cesium.Cartographic.fromCartesian(cart(pose.pos)), lat = c.latitude / rad, lon = c.longitude / rad, ax = enuAxes(lat, lon);
        const d = ax.map(k => V3m.dot(k, pose.dir)), p = predicted(t);
        recentShots.push({ until: Date.now() + 5000, f: {
            n: +(shot.key = String(++shotNo)), i: t.id, m: Math.round(multiplayer.getServerTime()), o: [+lat.toFixed(7), +lon.toFixed(7), +c.height.toFixed(1)],
            d: [+(Math.atan2(d[0], d[1]) / rad).toFixed(1), +(Math.asin(clamp(d[2], -1, 1)) / rad).toFixed(1)],
            p: [+p[0].toFixed(6), +p[1].toFixed(6), Math.round(p[2])], w: t.w
        } });
    }

    function shotsToSend() {
        while (recentShots.length && recentShots[0].until < Date.now()) recentShots.shift();
        return recentShots.length ? { f: recentShots.slice(-4).map(x => x.f) } : null;
    }

    function updateArms(now) {
        const car = missileCar();
        if (arms && (!car || arms.ang !== car.ang)) { arms.models.forEach(m => typeof m !== "string" && dropModel(m)); arms = null; }
        if (!car) return;
        if (!arms) arms = { ang: car.ang, loaded: car.conf.tubes.map(() => true), models: car.conf.tubes.map(() => null), wait: 0, lastShot: -1e9, reloadAt: 0 };
        const mine = arms;
        if (!arms.loaded.some(Boolean) && now >= arms.reloadAt) arms.loaded = arms.loaded.map(() => true);

        // 発射管の中のミサイル。蓋が閉じている間は見えないので描かない
        const open = (geofs.animation.values[car.conf.lid] || 0) > car.conf.lidOpen * 0.03;
        arms.loaded.forEach((full, i) => {
            const m = arms.models[i];
            if (full && !m) {
                arms.models[i] = "loading";
                loadMissile().then(x => { if (arms === mine && mine.loaded[i] && mine.models[i] === "loading") mine.models[i] = x; else dropModel(x); })
                    .catch(e => log("ミサイルのモデルを読めません", e));
            } else if (m && m !== "loading") {
                m.show = full && open;
                if (m.show) { const p = tubePose(car.ac, car.conf, car.ang, i); m.modelMatrix = poseMatrix(p.pos, p.dir, p.up); }
            }
        });

        if (arms.wait) {
            const b = now > arms.wait ? { no: "発射できませんでした" } : fireBlock(car, now);
            if (!b) fire(car, now);
            else if (b.no) { arms.wait = 0; shotText = { text: b.no, until: now + 3000 }; }
            else if (b.lid) openLids(car.conf);
        }
    }

    /* ------------------------------------------------------------------ *
     *  警報装置: 自分が狙われている時に、どの機体に乗っていても出る
     *    ロックオン警報 : レーダー車が自分を目標に選んだ、または SAM がその目標情報を受け取った
     *    ミサイル接近警報: 自分へ向かうミサイルが飛んでいる
     * ------------------------------------------------------------------ */
    const lockers = new Map();          // 自分を狙っている車両のユーザーID -> { at, kind }
    const LOCK_LIFE_MS = 12000;         // 遠くの車両の情報は約10秒ごとにしか届かない

    // 届いたデータの中で、目標が自分になっているかを見る
    function noteLock(id, m) {
        const me = String(multiplayer.myId || "");
        const aimed = m && (m.k === "s" ? m.a : m.k === "r" && m.t ? m.t.i : "");
        if (me && String(aimed || "") === me) lockers.set(id, { at: Date.now(), kind: m.k }); else lockers.delete(id);
    }

    const warnKind = { r: "レーダー", s: "SAM" };
    const clockOf = (turn) => (Math.round((((turn % 360) + 360) % 360) / 30) % 12 || 12) + "時";       // 12時 = 正面

    // これから加速する分も見込んで、その距離を飛ぶのにかかる秒数
    function secondsFor(t, meters, away) {      // away = 自機がミサイルから遠ざかる速さ (m/s)
        let sec = 0;
        for (; meters > 0 && sec < MISSILE.maxSec; sec += 0.25) meters -= Math.max(50, missileSpeed(t + sec) - away) * 0.25;
        return sec;
    }

    function threats() {
        const ac = geofs.aircraft.instance, own = ac.llaLocation, heading = (ac.htr && ac.htr[0]) || 0, locks = [], shots = [];
        for (const [id, x] of lockers) {
            const u = multiplayer.users && multiplayer.users[id], p = u && currentPosition(u);
            if (!p || Date.now() - x.at > LOCK_LIFE_MS) { lockers.delete(id); continue; }
            const rel = relative(own, p.lat, p.lon);
            locks.push({ kind: x.kind, km: rel.km, turn: rel.brg - heading, name: userName(u) });
        }
        for (const m of flights) {
            if (!m.atMe || m.done || m.decoy) continue;
            const c = Cesium.Cartographic.fromCartesian(cart(m.pos)), rel = relative(own, c.latitude / rad, c.longitude / rad);
            const km = Math.hypot(rel.km, (c.height - own[2]) / 1000);
            const me = targetNow(m), away = V3m.dot(me.vel, V3m.unit(V3m.sub(me.pos, m.pos)));
            shots.push({ km, turn: rel.brg - heading, up: Math.atan2(c.height - own[2], rel.km * 1000 || 1) / rad, sec: secondsFor(m.t, km * 1000, away),
                flare: flareSide(me.vel.map(x => -x), V3m.sub(m.pos, me.pos)) });
        }
        return { locks: locks.sort((a, b) => a.km - b.km), shots: shots.sort((a, b) => a.km - b.km) };
    }

    let warnBox = null, warnScope = null, warnOn = false, warnFailed = false;
    function buildWarning() {
        const font = "font-family:" + FONT.replace(/"/g, "'") + ";";
        warnBox = {
            root: el("div", { style: "position:fixed;z-index:61;left:50%;top:110px;transform:translateX(-50%);pointer-events:none;display:none;padding:8px 20px;border:2px solid;border-radius:6px;text-align:center;line-height:1.6;" + font }),
            title: el("div", { style: "font-size:18px;font-weight:700;" }), text: el("div", { style: "font-size:14px;font-weight:600;" })
        };
        warnBox.root.append(warnBox.title, warnBox.text);
        warnScope = el("canvas", { width: 300, height: 300, style: "position:fixed;z-index:60;right:100px;top:70px;width:150px;height:150px;pointer-events:none;display:none;" });
        document.body.append(warnBox.root, warnScope);
    }

    // 方向を示す丸い表示器。上が機首の方向、内側ほど近い
    function drawWarnScope(t) {
        const x = warnScope.getContext("2d"), C = 150;
        x.clearRect(0, 0, 300, 300);
        x.fillStyle = "rgba(2,19,15,.85)"; x.strokeStyle = COL.dim; x.lineWidth = 3;
        x.beginPath(); x.arc(C, C, 144, 0, 7); x.fill(); x.stroke();
        x.beginPath(); x.arc(C, C, 72, 0, 7); x.stroke();
        x.beginPath();
        for (let a = 0; a < 360; a += 30) {
            const s = Math.sin(a * rad), c = Math.cos(a * rad);
            x.moveTo(C + 144 * s, C - 144 * c); x.lineTo(C + 130 * s, C - 130 * c);
        }
        x.stroke();
        x.strokeStyle = COL.text;
        x.beginPath(); x.moveTo(C, C - 16); x.lineTo(C + 11, C + 13); x.lineTo(C - 11, C + 13); x.closePath(); x.stroke();
        const at = (o) => { const r = 32 + 96 * clamp(o.km / MISSILE.maxKm, 0, 1); return [C + r * Math.sin(o.turn * rad), C - r * Math.cos(o.turn * rad)]; };
        x.textAlign = "center"; x.font = "700 26px " + FONT;
        const drawn = [];
        for (const o of t.locks) {
            let [px, py] = at(o);
            while (drawn.some(q => Math.abs(q[0] - px) < 34 && Math.abs(q[1] - py) < 34)) py += 36;     // 同じ場所の車両は下へずらす
            drawn.push([px, py]);
            x.strokeStyle = x.fillStyle = COL.orange; x.lineWidth = 3;
            x.strokeRect(px - 16, py - 16, 32, 32); x.fillText(o.kind === "s" ? "S" : "R", px, py + 9);
        }
        for (const o of t.shots) {
            const [px, py] = at(o);
            x.strokeStyle = COL.foe; x.lineWidth = 2;
            x.beginPath(); x.moveTo(C, C); x.lineTo(px, py); x.stroke();
            x.fillStyle = COL.foe;
            x.beginPath(); x.moveTo(px, py - 15); x.lineTo(px + 12, py); x.lineTo(px, py + 15); x.lineTo(px - 12, py); x.closePath(); x.fill();
        }
    }

    /* ---- 警報音（GeoFSを消音にしている間は鳴らさない） ---- */
    let sound = null, beepAt = 0, beepHigh = false;
    function beep(hz, sec) {
        if (!WARN_VOLUME || (geofs.preferences && geofs.preferences.sound === false)) return;
        try {
            sound = sound || new (window.AudioContext || window.webkitAudioContext)();
            if (sound.state === "suspended") sound.resume();
            const o = sound.createOscillator(), v = sound.createGain(), t = sound.currentTime, top = 0.25 * clamp(WARN_VOLUME, 0, 1);
            o.type = "square"; o.frequency.value = hz;
            v.gain.setValueAtTime(0, t); v.gain.linearRampToValueAtTime(top, t + 0.005);
            v.gain.setValueAtTime(top, t + sec - 0.01); v.gain.linearRampToValueAtTime(0, t + sec);
            o.connect(v); v.connect(sound.destination); o.start(t); o.stop(t + sec);
        } catch (e) { /* 音が出せない環境では表示だけにする */ }
    }

    // 約0.1秒ごとに呼ばれる
    function updateWarning(now) {
        const t = WARNING && !damage ? threats() : { locks: [], shots: [] }, shot = t.shots[0], lock = t.locks[0];
        const away = WARNING && !damage && now < evadedUntil;       // フレアでかわした直後
        const on = !!(shot || lock || away);
        if (!on) {
            if (warnOn) { warnBox.root.style.display = warnScope.style.display = "none"; warnOn = false; }
            return;
        }
        if (!warnBox) buildWarning();
        if (!warnOn) beepAt = 0;
        warnOn = true;
        const s = warnBox.root.style, blink = Math.floor(now / 200) % 2 === 0;
        if (shot) {
            warnBox.title.textContent = "ミサイル接近" + (t.shots.length > 1 ? " ×" + t.shots.length : "");
            warnBox.text.textContent = clockOf(shot.turn) + "方向" + (shot.up > 15 ? "・上" : shot.up < -15 ? "・下" : "") + "　" + shot.km.toFixed(1) + "km　あと約" + Math.max(0, Math.round(shot.sec)) + "秒"
                + (FLARE.key && shot.km <= FLARE.maxKm ? "　[" + FLARE.key.toUpperCase() + "] フレア（効果 " + { front: "大", side: "中", back: "小" }[shot.flare] + "）" : "");
            s.color = "#fff"; s.borderColor = COL.foe; s.background = blink ? "rgba(190,20,10,.92)" : "rgba(70,8,6,.88)";
        } else if (away) {
            warnBox.title.textContent = "回避成功";
            warnBox.text.textContent = "ミサイルがフレアへそれました";
            s.color = COL.green; s.borderColor = COL.green; s.background = "rgba(4,34,18,.88)";
        } else {
            const both = new Set(t.locks.map(x => x.kind));
            warnBox.title.textContent = "ロックオン警報";
            warnBox.text.textContent = [...both].map(k => warnKind[k]).join("・") + "　" + clockOf(lock.turn) + "方向　" + lock.km.toFixed(1) + "km　" + lock.name;
            s.color = COL.orange; s.borderColor = COL.orange; s.background = "rgba(40,26,6,.86)";
        }
        s.display = warnScope.style.display = "";
        const box = warnBox.root.getBoundingClientRect();       // 画面が狭いときは方向計を枠の下へ
        warnScope.style.top = (box.right > warnScope.offsetLeft ? Math.round(box.bottom) + 10 : 70) + "px";
        drawWarnScope(t);
        if (now >= beepAt) {
            if (shot) { beepHigh = !beepHigh; beep(beepHigh ? 1500 : 1050, 0.09); beepAt = now + (shot.sec < 5 ? 100 : 180); }
            else if (!away) { beep(800, 0.12); beepAt = now + 700; }
        }
    }

    function updateArmsHud(now) {
        if (!hud) return;
        const on = !!arms;
        hud.arm.style.display = on ? "" : "none";
        if (!on) return;
        const car = missileCar(), left = arms.loaded.filter(Boolean).length, fly = flights.filter(m => m.own && !m.done);
        const b = car && fireBlock(car, now);
        let msg = "", color = COL.text;
        if (shotText && now < shotText.until) { msg = shotText.text; color = shotText.hit ? COL.green : COL.orange; }
        else if (arms.wait) { msg = "発射準備 - " + ((b && b.wait) || ""); color = COL.orange; }
        else if (fly.length) msg = "飛翔中 " + fly.length + "発 / 目標まで " + (Math.min(...fly.map(m => m.dist)) / 1000).toFixed(1) + "km";
        else if (b && b.no) msg = b.no;
        else msg = "発射できます";
        hud.armCount.textContent = "残り " + left + " / " + arms.loaded.length + "発";
        hud.armText.textContent = msg; hud.armText.style.color = color;
        hud.armButton.style.opacity = b && b.no ? "0.5" : "1";
    }

    // 飛んでいる自分のミサイルの目印
    function markFlight(m) {
        const scene = geofs.api.viewer.scene, cam = scene.camera, C = Cesium, pos = cart(m.pos);
        const front = C.Cartesian3.dot(C.Cartesian3.subtract(pos, cam.positionWC, new C.Cartesian3()), cam.directionWC) > 0;
        const project = C.SceneTransforms.worldToWindowCoordinates || C.SceneTransforms.wgs84ToWindowCoordinates;
        const q = front && project(scene, pos), r = scene.canvas.getBoundingClientRect();
        m.mark.style.display = q ? "" : "none";
        if (!q) return;
        m.mark.style.left = r.left + q.x * r.width / scene.canvas.clientWidth + "px";
        m.mark.style.top = r.top + q.y * r.height / scene.canvas.clientHeight + "px";
        m.mark.textContent = "◇ " + (m.dist < 1e6 ? (m.dist / 1000).toFixed(1) + "km" : "");
    }

    let missileLoopOn = false, missileAt = 0, missileFailed = false;
    function startMissileLoop() {
        if (missileLoopOn) return;
        missileLoopOn = true;
        missileAt = performance.now();
        (function loop() {
            requestAnimationFrame(loop);
            const now = performance.now(), dt = Math.min((now - missileAt) / 1000, 0.25);
            missileAt = now;
            try {
                if (!geofs.pause) {
                    updateArms(now);
                    for (const m of flights) {
                        for (let rest = dt; rest > 1e-4 && !m.done; rest -= 0.02) stepMissile(m, Math.min(rest, 0.02));
                        if (m.done) continue;
                        if (m.model) { m.model.show = true; m.model.modelMatrix = poseMatrix(m.pos, m.dir, V3m.unit(m.pos)); }
                        if (m.t < 5) puff("fire", V3m.add(m.pos, m.dir, -1.8), 2.2, 0.6, 0.12, 1);     // 噴射の炎
                        if (m.mark) markFlight(m);
                    }
                    for (let i = flights.length - 1; i >= 0; i--) if (flights[i].done) flights.splice(i, 1);
                    updatePuffs(dt);
                }
                updateArmsHud(now);
            } catch (e) {
                if (!missileFailed) { missileFailed = true; console.error("[Type11 Live Radar] ミサイル", e); }
            }
        })();
    }

    document.addEventListener("keydown", (e) => {
        if (!FIRE_KEY || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.key.toLowerCase() !== FIRE_KEY.toLowerCase()) return;
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) return;
        if (missileCar()) requestFire();
    });

    function updateSam(ac) {
        if (!ac) {
            hudTarget = null;
            if (hud) hud.box.style.display = "none";
            return;
        }
        if (!hud) buildHud();
        hud.box.style.display = "";
        const own = ac.llaLocation, from = nearby(radars, own)[0];
        const t = from && from.info.target;
        hudTarget = t || null;
        outgoing = Object.assign({ v: 1, x: 1, e: +HIT_EFFECT, k: "s", a: t ? t.id : "" }, shotsToSend());
        if (samOf(ac).missile) startMissileLoop();
        hud.title.textContent = t ? "目標情報 受信中 ← " + userName(from.user) : "目標情報 待機中";
        hud.title.style.color = t ? COL.green : COL.orange;
        hud.name.style.display = t ? "" : "none";
        hud.rows.forEach(x => { x.d.style.display = t ? "flex" : "none"; });
        if (!t) return;

        const [lat, lon, alt] = predicted(t), rel = relative(own, lat, lon);
        const turn = ((rel.brg - ac.htr[0] + 540) % 360 + 360) % 360 - 180;
        const side = Math.abs(turn) < 3 ? "正面" : (turn > 0 ? "右 " : "左 ") + Math.abs(Math.round(turn)) + "°";
        const up = Math.atan2(alt - own[2] - rel.km * rel.km / 12.742, rel.km * 1000) / rad;
        const values = [pad(Math.round(rel.brg) % 360, 3) + "°（" + side + "）", rel.km.toFixed(1) + " km",
            Math.round(alt * 3.28084).toLocaleString() + " ft", Math.round(t.kt) + " kt", up.toFixed(1) + "°", aimText || "-"];
        hud.name.textContent = t.name + (t.aircraft ? " / " + t.aircraft : "");
        hud.rows.forEach((x, i) => { x.val.textContent = values[i]; });
        hud.markText.textContent = t.name + "  " + rel.km.toFixed(1) + "km";
    }

    /* ------------------------------------------------------------------ *
     *  レーダー車側: 検索パネル
     * ------------------------------------------------------------------ */
    let panel = null;
    const MAX_RESULTS = 20;
    const normalize = (x) => String(x).normalize("NFKC").toLowerCase();

    // 名前か機体名に、入力した語がすべて含まれる機体を返す。探知中のものを先に、近い順
    function searchTargets(query, own) {
        const words = normalize(query).split(/\s+/).filter(Boolean), list = [];
        for (const id in multiplayer.users || {}) {
            const u = multiplayer.users[id], p = currentPosition(u);
            if (!p || samCars.has(id)) continue;
            const name = userName(u), craft = aircraftName(u), key = normalize(name + " " + craft);
            if (words.every(w => key.includes(w))) list.push({ id, name, craft, found: tracks.has(id), member: isMember(id), foe: tracks.has(id) && canShoot(id, p.lat, p.lon), km: relative(own, p.lat, p.lon).km });
        }
        return list.sort((a, b) => b.foe - a.foe || b.found - a.found || b.member - a.member || a.km - b.km);
    }

    function select(id) { selected = id; lastDraw = 0; if (panel) panel.render(); }

    function buildPanel() {
        const near = document.querySelector('button[data-toggle-panel=".geofs-aircraft-list"]');
        const host = document.querySelector(".geofs-ui-left") || document.body;
        const button = el("button", { className: "mdl-button mdl-js-button geofs-f-standard-ui", textContent: "Radar", title: "レーダーで機体を検索して、近くの SAM へ情報を送る" });
        button.setAttribute("data-toggle-panel", ".t11-panel");
        if (near) near.after(button); else document.body.appendChild(button);

        const heading = (x) => el("h3", { textContent: x, style: "font-size:20px;line-height:1.4;margin:16px 0 8px;" });
        const small = "font-size:12px;line-height:1.6;margin:6px 0;overflow-wrap:anywhere;";
        const power = el("div", { style: small + "font-weight:bold;" });
        const input = el("input", { type: "search", placeholder: "コールサインか機体名で検索", style: "width:100%;box-sizing:border-box;padding:6px 8px;font-size:14px;" });
        const list = el("div", { style: "max-height:260px;overflow-y:auto;margin:6px 0;" });
        const count = el("div", { style: small });
        const target = el("div", { style: small + "font-size:14px;" });
        const clear = el("button", { type: "button", className: "mdl-button mdl-js-button mdl-button--raised", textContent: "選択を解除" });
        const sams = el("div", { style: small + "font-size:13px;" });
        const root = el("div", { className: "geofs-list geofs-toggle-panel t11-panel geofs-stopKeyboardPropagation" },
            heading("レーダー目標の検索"), power, input, list, count,
            heading("選択中の目標"), target, clear, heading("近くの SAM"), sams);
        root.setAttribute("data-noblur", "true");
        root.style.cssText = "padding:0 16px 16px;box-sizing:border-box;max-width:380px;";
        ["keydown", "keyup"].forEach(k => root.addEventListener(k, e => e.stopPropagation()));   // 入力が操縦に伝わらないようにする
        host.appendChild(root);

        const rows = new Map();     // 更新中のクリックが外れないよう、行の要素は使い回す
        function rowOf(id) {
            if (!rows.has(id)) {
                const name = el("span", { style: "min-width:0;overflow-wrap:anywhere;" }), km = el("span", { style: "white-space:nowrap;" });
                const b = el("button", { type: "button", style: "display:flex;width:100%;justify-content:space-between;gap:8px;padding:6px 8px;border:0;border-bottom:1px solid rgba(0,0,0,.12);text-align:left;font-size:13px;color:inherit;" }, name, km);
                b.addEventListener("click", () => { if (tracks.has(id)) select(selected === id ? null : id); });
                rows.set(id, { b, name, km });
            }
            return rows.get(id);
        }

        function render() {
            const own = geofs.aircraft.instance.llaLocation, on = rotating || !REQUIRE_ANTENNA;
            power.textContent = on ? "レーダー ON" : "レーダー OFF - X で空中線を展開し、Z で回すと探知を始めます";
            power.style.color = on ? "#1b8a3f" : "#b36b00";

            const found = searchTargets(input.value, own), shown = found.slice(0, MAX_RESULTS);
            const items = shown.map(f => {
                const r = rowOf(f.id);
                r.name.textContent = (f.member ? "◆ " : "") + f.name + " / " + f.craft;
                r.km.textContent = f.km < 10 ? f.km.toFixed(1) + "km" : Math.round(f.km) + "km";
                r.b.style.color = f.foe ? "#c62828" : "inherit";
                r.b.style.fontWeight = f.foe ? "bold" : "normal";
                r.b.disabled = !f.found;
                r.b.title = f.foe ? "ミサイルで撃てる相手です" : f.found ? "この機体を選ぶ" : "レーダーが探知していません";
                r.b.style.opacity = f.found ? "1" : "0.45";
                r.b.style.cursor = f.found ? "pointer" : "default";
                r.b.style.background = f.id === selected ? "rgba(255,193,7,.45)" : "transparent";
                return r.b;
            });
            if (items.length !== list.children.length || items.some((b, i) => list.children[i] !== b)) list.replaceChildren(...items);
            for (const id of rows.keys()) if (!multiplayer.users[id]) rows.delete(id);
            count.textContent = !found.length ? "見つかりませんでした。" : "探知中 " + found.filter(f => f.found).length + "機 / 該当 " + found.length + "機"
                + (shown.some(f => !f.found) ? "。薄い行は探知していない機体です。" : "。")
                + " 赤い文字はミサイルで撃てる相手、◆はこのアドオンを入れている人です。";

            const u = selected && multiplayer.users[selected], cars = nearby(samCars, own);
            clear.style.display = selected ? "" : "none";
            if (!selected) target.textContent = "なし。上の一覧か、レーダー画面の機影をクリックして選びます。";
            else if (!u) target.textContent = "見失いました（退出した可能性があります）。";
            else {
                const p = currentPosition(u), rel = p && relative(own, p.lat, p.lon);
                target.textContent = userName(u) + " / " + aircraftName(u) + (rel ? " - 方位 " + pad(Math.round(rel.brg) % 360, 3) + "°、" + rel.km.toFixed(1) + "km、"
                    + Math.round(p.alt * 3.28084).toLocaleString() + "ft、" + Math.round(p.kt) + "kt" : "") + (tracks.has(selected) ? "" : "（探知していません）");
            }
            sams.replaceChildren(...(cars.length ? cars.map(c => el("div", {
                textContent: userName(c.user) + " / " + aircraftName(c.user) + "（" + c.km.toFixed(1) + "km）: "
                    + (!sendingTarget() ? "目標の選択待ち" : c.info.ack === selected ? "受信を確認" : "送信中…")
            })) : [el("div", { textContent: LINK_KM + "km以内に、このアドオンを入れた SAM Car / SAM Track はいません。" })]));
        }
        input.addEventListener("input", render);
        input.addEventListener("keydown", (e) => {      // Enterで、いちばん近い探知中の機体を選ぶ
            if (e.key !== "Enter" || e.isComposing || !input.value.trim()) return;
            const first = searchTargets(input.value, geofs.aircraft.instance.llaLocation).find(f => f.found);
            if (first) select(first.id);
        });
        clear.addEventListener("click", () => select(null));
        setInterval(() => { try { if (root.offsetParent && activeModel) render(); } catch (e) { log("検索欄の更新エラー", e); } }, 1000);
        panel = { button, root, render };
    }

    function showPanel(on) {
        if (!panel) { if (!on) return; buildPanel(); }
        panel.button.style.display = on ? "" : "none";
        if (!on) panel.root.style.display = "none"; else if (panel.root.style.display === "none") panel.root.style.display = "";
    }

    // 後部席のカメラなのに車両が見つからない状態が続いたら、1回だけ自動で出す
    let missingSince = 0, diagShown = false;
    function watchMissing() {
        const inSeat = /^FireControl/.test((geofs.camera && geofs.camera.currentModeName) || "");
        if (!inSeat || diagShown) { missingSince = 0; return; }
        if (!missingSince) missingSince = Date.now();
        if (Date.now() - missingSince > 8000) { diagShown = true; showDiagnosis(); }
    }

    // ミサイルのモデル（type11samammo1.glb から1発分を取り出したもの。弾頭が +Z、上が +Y、原点は中心）
    const MISSILE_GLB = "Z2xURgIAAAAAawAA3AMAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmUiOjAsInNjZW5lcyI6W3sibm9kZXMiOlswXX1dLCJub2RlcyI6W3sibWVzaCI6MCwibmFtZSI6Im1pc3NpbGUifV0sIm1lc2hlcyI6W3sicHJpbWl0aXZlcyI6W3siYXR0cmlidXRlcyI6eyJQT1NJVElPTiI6MCwiTk9STUFMIjoxfSwiaW5kaWNlcyI6MiwibWF0ZXJpYWwiOjB9XX1dLCJtYXRlcmlhbHMiOlt7ImRvdWJsZVNpZGVkIjp0cnVlLCJuYW1lIjoibWlzc2lsZSIsInBick1ldGFsbGljUm91Z2huZXNzIjp7ImJhc2VDb2xvckZhY3RvciI6WzAuMDI0NzM4MDk3NTYzMzg1OTYzLDAuMDI0NzM4MDk3NTYzMzg1OTYzLDAuMDI0NzM4MDk3NTYzMzg1OTYzLDFdLCJtZXRhbGxpY0ZhY3RvciI6MCwicm91Z2huZXNzRmFjdG9yIjowLjV9fV0sImFjY2Vzc29ycyI6W3siYnVmZmVyVmlldyI6MCwiY29tcG9uZW50VHlwZSI6NTEyNiwiY291bnQiOjk2OCwidHlwZSI6IlZFQzMiLCJtaW4iOlstMC4yMDM5MTI5ODgzMDUwOTE4NiwtMC4yMDM5MTMwMDMyMDYyNTMwNSwtMS4zOTQ3NjUzNzcwNDQ2Nzc3XSwibWF4IjpbMC4yMDM5MTI5ODgzMDUwOTE4NiwwLjIwMzkxMzAwMzIwNjI1MzA1LDEuMzk0NzY1Mzc3MDQ0Njc3N119LHsiYnVmZmVyVmlldyI6MSwiY29tcG9uZW50VHlwZSI6NTEyNiwiY291bnQiOjk2OCwidHlwZSI6IlZFQzMifSx7ImJ1ZmZlclZpZXciOjIsImNvbXBvbmVudFR5cGUiOjUxMjMsImNvdW50IjoxNTcyLCJ0eXBlIjoiU0NBTEFSIn1dLCJidWZmZXJWaWV3cyI6W3siYnVmZmVyIjowLCJieXRlT2Zmc2V0IjowLCJieXRlTGVuZ3RoIjoxMTYxNiwidGFyZ2V0IjozNDk2Mn0seyJidWZmZXIiOjAsImJ5dGVPZmZzZXQiOjExNjE2LCJieXRlTGVuZ3RoIjoxMTYxNiwidGFyZ2V0Ijoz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QgJPAkICPwJsAWoBWQFsAVkBXAF4AXUBagF4AWoBbAFbAl4CUgJbAlICTwJcAnkBbgFcAm4BUQI+AlsBawE+AmsBTgJJAmYBcAFJAnABUwJUAnEBdAFUAnQBVwJLAmgBZAFLAmQBRwJGAmMBYAFGAmABQwJKAk0CSAJKAkgCRQJnAWUBXwFnAV8BYgFyAW8BZQFyAWUBZwFVAlgCTQJVAk0CSgJWAnMBaQFWAmkBTAJEAmEBZgFEAmYBSQKqA6wDoAOqA6ADnQOcA58DhwOcA4cDgwOCA4QDXAOCA1wDWQNYA1oDMgNYAzIDLwMuAzADBAMuAwQDAQMAAwIDwgIAA8ICvwK+AsAChAK+AoQCgQKAAoICzwGAAs8BzAHKAc0BQAHKAUABPAE7AT4BAgE7AQIB/gD9AAABwAD9AMAAvAC7AL4AkgC7AJIAjgCNAJAAaACNAGgAZABjAGYAPgBjAD4AOgA5ADwAJAA5ACQAIAAfACIAGwAfABsAGAAZAB0AKQAZACkAJgAnACsAQwAnAEMAQABBAEUAbQBBAG0AagBrAG8AlwBrAJcAlACVAJkAxQCVAMUAwgDDAMcABwHDAAcBBAEFAQoBRgEFAUYBQgFDAUcBBAJDAQQCAQIDAgYCiQIDAokChwKIAowCyAKIAsgCxQLGAskCCQPGAgkDBwMIAwsDNwMIAzcDNQM2AzkDYQM2A2EDXwNgA2MDiwNgA4sDiQOGA54DjwOGA48DbwOKA44DpgOKA6YDowOkA6cDrgOkA64DqwOiA6kDmwObA4EDVwNXAy0D/wL/Ar0CfwJ/AssBPQE9Af8AvQC9AI8AZQBlADsAIQAhABoAKAAoAEIAbABsAJYAxADEAAYBRAFEAQIChgKGAsQCBgMGAzQDXgNeA4gDogOiA5sDVwNXA/8CfwJ/Aj0BvQC9AGUAIQAhACgAbABsAMQARAFEAYYCBgMGA14DogOiA1cDfwJ/Ar0AIQAhAGwARAFEAQYDogOiA38CIQAhAEQBogM2ADAASAA2AEgATwDBAAEBCwHBAAsBywCYAHAAeACYAHgAqABiAzoDJANiAyQDVAOFAsECtQKFArUCeQIcACMAMQAcADEALQCKAgcC/wGKAv8BewJdA4UDbQNdA20DUQOTAL8AyQCTAMkApQDGAJoAqQDGAKkAzQCMA2QDVQOMA1UDcQPQAYMCdwLQAXcC0wEqAB4ALwAqAC8ANQDHAosCfQLHAn0CuQIzA1sDTwMzA08DHwNpAJEAowBpAKMAcwAIAcgAzwAIAc8ADwGlA40DcwOlA3MDkwNBAc4B0QFBAdEBSwFEACwANwBEADcAVwAKA8oCuwIKA7sC+wIFAzEDHgMFAx4D+gI/AGcAcQA/AHEAVQBFAQkBEQFFAREBTQGhA60DlwOhA5cDkQOvA6gDlQOvA5UDmQMDAT8BSQEDAUkBDQFuAEYAWQBuAFkAdQA4AwwD/gI4A/4CIgPDAgMD9wLDAvcCtwIlAD0AUwAlAFMAMwAFAkgBTwEFAk8B/QGwAIAAuQCwALkA1QAgA1ADSAMgA0gDGAOUA3QDbAOUA2wDegNYADgAUQBYAFEAXwD5Ah0DFgP5AhYD6gKaA5YDfAOaA3wDgAN2AFoAYQB2AGEAfQC4AvgC6AK4AugCqAKnAHcAfwCnAH8ArwB6ArYCpgJ6AqYCcgLOAKoAsQDOALEA3QDUAXgCbwLUAW8C1wEQAdAA3wAQAd8AHwFMAdIB1QFMAdUBUwFOARIBIQFOASEBVQEOAUoBUQEOAVEBHQH+AVABWAH+AVgB+gHMAAwBGwHMABsB2wB8AgAC/AF8AvwBdAKmAMoA2QCmANkArQC6An4CdgK6AnYCqgJ0AKQAqwB0AKsAewD8ArwCrAL8AqwC7AJWAHIAeQBWAHkAXQCSA5gDfwOSA38DeAMhA/0C7gIhA+4CGgM0AFQAWwA0AFsATQBwA5ADdgNwA3YDaANTAyMDHANTAxwDTAMuADIASwAuAEsARwBSA24DZgNSA2YDSgNyA1YDTgNyA04DagOHATEBgQGHAYEBjwFxAqUClQJxApUCYQLeALIA1wDeANcA8QDYAXACXwLYAV8C2wEgAeAA8wAgAfMALwFUAdYB2QFUAdkBhQFWASIBMgFWATIBiAEeAVIBgwEeAYMBLQH5AVcBigH5AYoB9gHcABwBKwHcACsB7wBzAvsB+AFzAvgBZAKuANoA7QCuAO0A0wCpAnUCZgKpAmYCmgJ8AKwA0QB8ANEAtQDrAqsCnALrApwC2AJeAHoAswBeALMAnQB3A30DRQN3A0UDPgMZA+0C2gIZA9oC9AJOAFwAmwBOAJsAhwBnA3UDPANnAzwDKANLAxsD9gJLA/YCEgNJAEwAhQBJAIUAgQBJA2UDJgNJAyYDEANpA00DFANpAxQDKgNQAEoAggBQAIIAiQAXA0cDDgMXAw4D8gJ5A2sDLAN5AywDQANgAFIAiwBgAIsAnwDpAhUD8ALpAvAC1gJ+A3sDQgN+A0IDRgN+AGIAoQB+AKEAtwCnAucC1AKnAtQCmAIWASQBsgEWAbIBrQEuAYQBiwEuAYsBfQH1AYkBkgH1AZIB8gHwACwBewHwAHsBNQFjAvcB9AFjAvQBOgLUAO4AMwHUADMBJQGZAmUCPAKZAjwCbAK2ANIAIwG2ACMBFQHXApsCbgLXAm4CkgKeALQAEwGeABMB9wA9A0MD5QI9A+UC3gLzAtkClALzApQCogKIAJwA9QCIAPUA5wAnAzsD3AInA9wCzgIRA/UCpAIRA6QCsgKDAIYA5QCDAOUA4QAPAyUDzAIPA8wCsAIpAxMDtAIpA7QC0AKKAIQA4gCKAOIA6QDxAg0DrgLxAq4CoAI/AysD0gI/A9IC4AKgAIwA6wCgAOsA+QDVAu8CngLVAp4CkAJEA0ED4gJEA+IC5gK4AKIA+wC4APsAFwGXAtMCjgKXAo4CagLWALoAGQHWABkBJwFiApYCaAJiAmgCOALyANgAKQHyACkBNwHcAWACNQLcATUC3wEwAfQAOQEwATkBfwGGAdoB3QGGAd0BjQEmAiwCMgIyAi8CKQIpAiMCHQIdAhcCEQIRAgsC6gHqAckBwwHDAb0BtwG3AbEBqwGrAaUBmQGZAaIBqAGoAa4BtAG0AboBwAHAAcYB5wHnAQgCDgIOAhQCGgIaAiACJgImAjICKQIpAh0CEQIRAuoBwwHDAbcBqwGrAZkBqAGoAbQBwAHAAecBDgIOAhoCJgImAikCEQIRAsMBqwGrAagBwAHAAQ4CJgImAhECqwGrAcABJgKRAm0CEwKRAhMCGAL4ABQBrAH4AKwBpwHdAuMCMwLdAjMCLgKhApMCGQKhAhkCHgLoAPYApgHoAKYBoQHNAtsCLQLNAi0CKAKxAqMCHwKxAh8CJALjAOYAoAHjAKABlwGvAssCJwKvAicCIgLPArMCJQLPAiUCKgLqAOQAmAHqAJgBowGfAq0CIQKfAiECHALfAtECKwLfAisCMAL6AOwApAH6AKQBqQGPAp0CGwKPAhsCFgLkAuECMQLkAjECNAIYAfwAqgEYAaoBrwFpAo0CFQJpAhUCEAIoARoBsAEoAbABtQE3AmcCDwI3Ag8CCgI4ASoBtgE4AbYBuwHgATYCCQLgAQkC6AGAAToBvAGAAbwBwQGOAd4B5gGOAeYBxQGQAYIBwgGQAcIBxwF+AYwBxAF+AcQBvwHxAZEByAHxAcgB6QE2AXwBvgE2Ab4BuQE5AvMB6wE5AusBDAImATQBuAEmAbgBswFrAjsCDQJrAg0CEgLiAewBwgPiAcIDvQO+A8QDxwO+A8cDwQPjAe4BCgDjAQoABAADAAkABgADAAYAAADhAeQBBQDhAQUAAQDvAe0BCADvAQgACwDFA8MD7QHFA+0B7wG8A78D5AG8A+QB4QHAA8YD8AHAA/AB5QECAAcA7AECAOwB4gGUAZUBswOUAbMDsQOyA7UDuwOyA7sDuAOaAZ0BFgCaARYAEwASABUADwASAA8ADACTAZsBFACTARQADQCeAZYBEQCeAREAFwC5A7QDlgG5A5YBngGwA7YDmwGwA5sBkwG3A7oDnwG3A58BnAEOABAAlQEOAJUBlAE=";

    let lastDraw = 0, activeModel = null, foundAt = 0, drawn = false, reported = false, started = false, sweepHooked = false;

    // 映せない理由を1回だけ画面に出す
    function report(reason, e) {
        if (e) console.error("[Type11 Live Radar]", e);
        if (!reported) { reported = true; notify("映せません - " + reason); showDiagnosis(); }
    }

    setInterval(() => {
        try {
            if (!window.geofs || !window.multiplayer || !geofs.animation) return;
            if (!(geofs.aircraft && geofs.aircraft.instance && geofs.aircraft.instance.llaLocation)) return;
            if (!started) { started = true; notify("v2.11 起動。" + (HIT_EFFECT ? "ミサイルが命中すると、やり直すまでエンジンと操縦が止まります（設定 HIT_EFFECT で無効にできます）" : "ミサイルの影響を受けない設定です")); }
            hookUpdates();
            try { updateWarning(performance.now()); } catch (e) { if (!warnFailed) { warnFailed = true; console.error("[Type11 Live Radar] 警報", e); } }
            hookSend();

            const v = getVehicle();
            if (!v) {
                if (activeModel) {
                    activeModel = null; tracks.clear(); lastSweep = lastAz = null;
                    rotating = false; selected = null; showPanel(false);
                }
                outgoing = { v: 1, x: 1, e: +HIT_EFFECT, k: "p" };
                updateSam(samOf(geofs.aircraft.instance) ? geofs.aircraft.instance : null);
                watchMissing();
                return;
            }
            const now = Date.now();
            if (activeModel !== v.model) {
                activeModel = v.model;
                tracks.clear(); nextNo = 1; lastSweep = lastAz = null; lastFull = 0; lastDraw = 0;
                foundAt = now; drawn = reported = false;
                log("Type11 Radar Track を検出");
                selected = null;
                updateSam(null);
                showPanel(true);
                if (!sweepHooked) { sweepHooked = true; geofs.api.viewer.scene.preRender.addEventListener(showSweep); }
            }
            const radar = radarTick(v, now);
            outgoing = buildTarget() || { v: 1, x: 1, e: +HIT_EFFECT, k: "p" };
            if (now - lastDraw < DRAW_MS || (drawn && !cameraNear(v))) return;
            const tex = getScreenTexture(v);
            if (!tex || (tex.isDestroyed && tex.isDestroyed())) {
                if (now - foundAt > 15000) report("画面のテクスチャが見つかりません");
                return;
            }
            lastDraw = now;
            draw(v, radar, now);
            upload(tex);
            if (!drawn) { drawn = true; notify("実況表示に切り替えました"); }
        } catch (e) {
            report(e && e.message, e);
        }
    }, TICK_MS);
})();
