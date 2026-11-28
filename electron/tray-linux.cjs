// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// tray-linux.cjs - the app's system-tray item on Linux: a
// StatusNotifierItem (SNI) of its own, spoken over D-Bus.
//
// WHY not Electron's Tray on Linux: Electron registers its tray item with the
// SNI status "Active", always, and has no API to change it - and KDE shows an
// Active item in the visible tray. Tweakable Alarms wants its icon ALWAYS there
// but out of the way: status "Passive" = KDE keeps it under the tray's chevron
// (the hidden-icons popup), and "Active" while an alarm rings brings it into
// the visible tray. So this module serves the two small D-Bus interfaces a tray
// host reads: org.kde.StatusNotifierItem (icon, tooltip, status, clicks) and
// com.canonical.dbusmenu (its right-click menu, which the host draws itself).
// Pure JS (@homebridge/dbus-native): nothing native.
//
// createLinuxTray(opts) resolves to { setStatus(status), setMenu(menu),
// destroy() }, or REJECTS when there is no session bus or no tray host (no
// org.kde.StatusNotifierWatcher - e.g. a desktop without a tray, or Xvfb): the
// caller then falls back to Electron's Tray, so the window always stays
// reachable.
//
// opts: {
//   id, title           - the item's id + its name / tooltip
//   image               - the icon, a nativeImage (served at a few sizes - see
//                         sniPixmaps)
//   menu                - [{ label, click }, { type: 'separator' }, ...]
//                         (Electron's template shape)
//   onActivate()        - a left click on the icon
//   status              - 'Passive' | 'Active' | 'NeedsAttention' (the initial
//                         status)
// }
//==============================================================================

const { EventEmitter } = require('node:events');
const dbus = require('@homebridge/dbus-native');

const SNI_PATH = '/StatusNotifierItem';
const MENU_PATH = '/MenuBar';
const WATCHER = 'org.kde.StatusNotifierWatcher';
/**
 * Give up on a bus that never answers (a stuck daemon) so the fallback still
 * gets its turn.
 */
const SETUP_TIMEOUT_MS = 5000;
/**
 * D-Bus message types (the spec's numbering).
 */
const METHOD_RETURN = 2;
const ERROR_REPLY = 3;

/**
 * The icon as StatusNotifierItem pixmaps: ARGB32 in network byte order with
 * straight alpha, at a few sizes so the host can pick a sharp one.
 * nativeImage.toBitmap() is Skia's native format here:
 * BGRA, premultiplied.
 */
function sniPixmaps(img) {
  if (img.isEmpty()) return [];
  return [22, 32, 48, 64].map((size) => {
    const scaled = img.resize({ width: size, height: size, quality: 'best' });
    const { width, height } = scaled.getSize();
    const bgra = scaled.toBitmap();
    const argb = Buffer.alloc(bgra.length);
    for (let i = 0; i < bgra.length; i += 4) {
      const a = bgra[i + 3];
      const straight = (c) => (a === 0 || a === 255 ? c : Math.min(255, Math.round((c * 255) / a)));
      argb[i] = a;
      argb[i + 1] = straight(bgra[i + 2]);
      argb[i + 2] = straight(bgra[i + 1]);
      argb[i + 3] = straight(bgra[i]);
    }
    return [width, height, argb];
  });
}

const SNI_IFACE = {
  name: 'org.kde.StatusNotifierItem',
  methods: {
    Activate: ['ii', ''],
    SecondaryActivate: ['ii', ''],
    ContextMenu: ['ii', ''],
    Scroll: ['is', ''],
  },
  properties: {
    Category: 's',
    Id: 's',
    Title: 's',
    Status: 's',
    WindowId: 'i',
    IconThemePath: 's',
    IconName: 's',
    IconPixmap: 'a(iiay)',
    OverlayIconName: 's',
    OverlayIconPixmap: 'a(iiay)',
    AttentionIconName: 's',
    AttentionIconPixmap: 'a(iiay)',
    AttentionMovieName: 's',
    ToolTip: '(sa(iiay)ss)',
    ItemIsMenu: 'b',
    Menu: 'o',
  },
  signals: {
    NewTitle: [''],
    NewIcon: [''],
    NewAttentionIcon: [''],
    NewOverlayIcon: [''],
    NewToolTip: [''],
    NewStatus: ['s'],
  },
};

const MENU_IFACE = {
  name: 'com.canonical.dbusmenu',
  methods: {
    GetLayout: ['iias', 'u(ia{sv}av)'],
    GetGroupProperties: ['aias', 'a(ia{sv})'],
    GetProperty: ['is', 'v'],
    Event: ['isvu', ''],
    EventGroup: ['a(isvu)', 'ai'],
    AboutToShow: ['i', 'b'],
    AboutToShowGroup: ['ai', 'aiai'],
  },
  properties: { Version: 'u', TextDirection: 's', Status: 's', IconThemePath: 'as' },
  signals: {
    ItemsPropertiesUpdated: ['a(ia{sv})a(ias)'],
    LayoutUpdated: ['ui'],
    ItemActivationRequested: ['iu'],
  },
};

/**
 * The menu as dbusmenu items: id 0 is the root, the entries are 1..n in order.
 */
function menuModel(template) {
  const items = template.map((entry, i) => {
    const props =
      entry.type === 'separator'
        ? [['type', ['s', 'separator']]]
        : [
            ['label', ['s', String(entry.label)]],
            ['enabled', ['b', true]],
            ['visible', ['b', true]],
          ];
    return { id: i + 1, props, click: entry.click };
  });
  const rootProps = [['children-display', ['s', 'submenu']]];
  return { items, rootProps };
}

function pickProps(props, names) {
  return names && names.length ? props.filter(([k]) => names.includes(k)) : props;
}

function createLinuxTray(opts) {
  return new Promise((resolve, reject) => {
    let bus;
    try {
      bus = dbus.sessionBus(); // throws when there is no session bus address at all
    } catch (err) {
      reject(err);
      return;
    }
    const conn = bus.connection;
    let settled = false;
    let destroyed = false;
    const fail = (err) => {
      if (settled) {
        console.warn('[app] tray (D-Bus):', err && err.message);
        return;
      }
      settled = true;
      clearTimeout(timer);
      try {
        conn.end();
      } catch {
        /* already closed */
      }
      reject(err instanceof Error ? err : new Error(String(err && (err.message || err.name))));
    };
    const timer = setTimeout(
      () => fail(new Error('the session bus did not answer')),
      SETUP_TIMEOUT_MS,
    );
    // An 'error' with no listener would throw - and take the whole main process
    // down with it.
    conn.on('error', fail);
    // The library sends replies from inside its socket handler, so a value that
    // fails to marshal (a host asking for a property we do not have, say) would
    // throw there, uncaught. Catch it and answer that call with a D-Bus error
    // instead, so the app keeps running and the host is not left waiting. The
    // library swaps its send function once connected, so wrap the connected
    // one.
    conn.once('connect', () => {
      const send = conn.message;
      conn.message = (msg) => {
        try {
          send.call(conn, msg);
        } catch (err) {
          if (msg && msg.type === METHOD_RETURN && msg.replySerial) {
            try {
              send.call(conn, {
                type: ERROR_REPLY,
                serial: bus.serial++,
                replySerial: msg.replySerial,
                destination: msg.destination,
                errorName: 'org.freedesktop.DBus.Error.InvalidArgs',
                signature: 's',
                body: [String(err && err.message)],
              });
            } catch {
              /* nothing more to do */
            }
          }
        }
      };
    });

    const call = (msg) =>
      new Promise((res, rej) => bus.invoke(msg, (err, ...out) => (err ? rej(err) : res(out))));
    const dbusCall = (member, signature, body) =>
      call({
        destination: 'org.freedesktop.DBus',
        path: '/org/freedesktop/DBus',
        interface: 'org.freedesktop.DBus',
        member,
        signature,
        body,
      });

    // --- the StatusNotifierItem ----------------------------------------------
    const serviceName = `org.kde.StatusNotifierItem-${process.pid}-1`;
    const sni = new EventEmitter(); // emit('NewStatus', s) also sends the D-Bus signal
    Object.assign(sni, {
      Category: 'ApplicationStatus',
      Id: String(opts.id),
      Title: String(opts.title),
      Status: opts.status || 'Passive',
      WindowId: 0,
      IconThemePath: '',
      IconName: '',
      IconPixmap: sniPixmaps(opts.image),
      OverlayIconName: '',
      OverlayIconPixmap: [],
      AttentionIconName: '',
      AttentionIconPixmap: [],
      AttentionMovieName: '',
      ToolTip: ['', [], String(opts.title), ''],
      ItemIsMenu: false,
      Menu: MENU_PATH,
      Activate: () => setImmediate(() => opts.onActivate && opts.onActivate()),
      SecondaryActivate: () => {},
      ContextMenu: () => {},
      Scroll: () => {},
    });

    // --- its menu (com.canonical.dbusmenu) -----------------------------------
    // setMenu replaces the model and bumps the revision; LayoutUpdated tells
    // the host to re-read it.
    let model = menuModel(opts.menu || []);
    let revision = 1;
    const propsOf = (id) =>
      id === 0 ? model.rootProps : (model.items.find((it) => it.id === id) || {}).props || null;
    const runClick = (id) => {
      const item = model.items.find((it) => it.id === id);
      if (item && typeof item.click === 'function') setImmediate(() => item.click());
    };
    const menu = new EventEmitter();
    Object.assign(menu, {
      Version: 3,
      TextDirection: 'ltr',
      Status: 'normal',
      IconThemePath: [],
      GetLayout: (parentId, _depth, names) => {
        const node = (id, props, children) => [id, pickProps(props, names), children];
        const children =
          parentId === 0 ? model.items.map((it) => ['(ia{sv}av)', node(it.id, it.props, [])]) : [];
        const props = propsOf(parentId) || [];
        return [revision, node(parentId, props, children)];
      },
      GetGroupProperties: (ids, names) =>
        (ids.length ? ids : model.items.map((it) => it.id))
          .map((id) => [id, propsOf(id)])
          .filter(([, props]) => props)
          .map(([id, props]) => [id, pickProps(props, names)]),
      GetProperty: (id, name) => {
        const hit = (propsOf(id) || []).find(([k]) => k === name);
        return hit ? hit[1] : ['s', ''];
      },
      Event: (id, eventId) => {
        if (eventId === 'clicked') runClick(id);
      },
      EventGroup: (events) => {
        for (const [id, eventId] of events) if (eventId === 'clicked') runClick(id);
        return [];
      },
      AboutToShow: () => false,
      AboutToShowGroup: () => [[], []],
    });

    bus.exportInterface(sni, SNI_PATH, SNI_IFACE);
    bus.exportInterface(menu, MENU_PATH, MENU_IFACE);

    const register = () =>
      call({
        destination: WATCHER,
        path: '/StatusNotifierWatcher',
        interface: WATCHER,
        member: 'RegisterStatusNotifierItem',
        signature: 's',
        body: [serviceName],
      });

    // The tray host restarting (plasmashell crash / restart) drops every item:
    // register again when the watcher comes back.
    bus.signals.on(
      bus.mangle('/org/freedesktop/DBus', 'org.freedesktop.DBus', 'NameOwnerChanged'),
      (body) => {
        const [name, , newOwner] = body || [];
        if (name === WATCHER && newOwner && !destroyed) {
          register().catch((err) => console.warn('[app] tray: re-register failed:', err.message));
        }
      },
    );

    (async () => {
      const [hasWatcher] = await dbusCall('NameHasOwner', 's', [WATCHER]);
      if (!hasWatcher) throw new Error('no tray host on this desktop (no StatusNotifierWatcher)');
      const [reply] = await dbusCall('RequestName', 'su', [serviceName, 4]); // 4 = DO_NOT_QUEUE
      if (reply !== 1) throw new Error(`could not own ${serviceName} (reply ${reply})`);
      await dbusCall('AddMatch', 's', [
        `type='signal',sender='org.freedesktop.DBus',interface='org.freedesktop.DBus',member='NameOwnerChanged',arg0='${WATCHER}'`,
      ]);
      await register();
    })().then(
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          setStatus(status) {
            if (destroyed || sni.Status === status) return;
            sni.Status = status;
            sni.emit('NewStatus', status);
          },
          // A new menu (same template shape as opts.menu), e.g. its labels in
          // another language.
          setMenu(template) {
            if (destroyed) return;
            model = menuModel(template || []);
            revision += 1;
            menu.emit('LayoutUpdated', revision, 0);
          },
          destroy() {
            if (destroyed) return;
            destroyed = true;
            try {
              conn.end(); // the host sees our name vanish and drops the item
            } catch {
              /* already closed */
            }
          },
        });
      },
      (err) => fail(err),
    );
  });
}

module.exports = { createLinuxTray };
