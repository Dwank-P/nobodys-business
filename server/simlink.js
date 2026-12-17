'use strict';
// Builds a WoWSims Forever "gear only" link from a character's armory equipment, so a player can open the sim
// with their real gear in one click. Format mirrors the sim's own share links: an IndividualSimSettings protobuf,
// deflated (zlib) and base64-encoded in the URL hash, with ?i=g so only the Gear category is loaded.
const zlib = require('node:zlib');

const PROTO_VERSION = 4; // ProtoVersion.current_version_number in wowsims/forever proto/common.proto
// Armory slot names → ItemSlot order used by EquipmentSpec.items
const SLOTS = ['HEAD', 'NECK', 'SHOULDER', 'BACK', 'CHEST', 'WRIST', 'HANDS', 'WAIST', 'LEGS', 'FEET',
  'FINGER_1', 'FINGER_2', 'TRINKET_1', 'TRINKET_2', 'MAIN_HAND', 'OFF_HAND', 'RANGED'];
const PERMANENT_ENCHANT_SLOT = 0;

// --- minimal protobuf writer ---
function varint(n) {
  const out = [];
  let v = BigInt(n);
  if (v < 0n) v += 1n << 64n;
  do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; out.push(b); } while (v);
  return Buffer.from(out);
}
const field = (num, wire) => varint((num << 3) | wire);
const intField = (num, v) => (v ? Buffer.concat([field(num, 0), varint(v)]) : Buffer.alloc(0));
const msgField = (num, buf) => Buffer.concat([field(num, 2), varint(buf.length), buf]);

// equipped: Blizzard Profile API equipment.equipped_items
function gearFromArmory(equipped) {
  const bySlot = new Map((equipped || []).map((it) => [it.slot?.type, it]));
  const items = SLOTS.map((slot) => {
    const it = bySlot.get(slot);
    if (!it) return { id: 0 };
    const ench = (it.enchantments || []).find((e) => (e.enchantment_slot?.id ?? PERMANENT_ENCHANT_SLOT) === PERMANENT_ENCHANT_SLOT)?.enchantment_id;
    return { id: it.item?.id || 0, enchant: ench || 0 };
  });
  return items;
}

function encodeGearLink(items) {
  const itemSpecs = items.map((i) => msgField(1, Buffer.concat([intField(1, i.id), intField(3, i.enchant)])));
  const equipment = Buffer.concat(itemSpecs);
  const player = Buffer.concat([msgField(3, equipment), intField(54, PROTO_VERSION)]);
  const settings = Buffer.concat([msgField(3, player), intField(15, PROTO_VERSION)]);
  return zlib.deflateSync(settings).toString('base64');
}

module.exports = { gearFromArmory, encodeGearLink, SLOTS };
