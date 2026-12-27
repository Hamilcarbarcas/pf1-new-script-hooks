/*
 * Toggle Hooks
 *
 * Wraps the buff data model's _preUpdate (PF1 v12 moved buff update logic from
 * the document to `pf1.models.item.BuffModel`) to fire a preToggle script call
 * before a buff's active state is committed to the database. Returning false
 * from _preUpdate cancels the update, so setting shared.reject = true in the
 * script prevents the toggle from happening.
 *
 * `pf1.item.toggle` is no substitute: it fires after the change and cannot cancel.
 *
 * Fires for both turning on and off. Scripts receive:
 *  - state  : boolean, the new active state being applied
 *  - reason : string | null, "duration" when fired by expiration,
 *             null for manual toggles or direct item.update() calls
 *
 * Pre-Toggle Script Call API (via shared object):
 *  - shared.reject = true  Cancels the toggle. The buff's active state is not
 *                          changed and the toggle script call never fires.
 * A script that throws is reported with a notification; the toggle goes on, and
 * so do the item's other Pre-Toggle scripts.
 */

import { runCategory } from "./action-script-calls.mjs";

(() => {
"use strict";

const MODULE_ID = "pf1-new-script-hooks";
const CATEGORY_PRE_TOGGLE = "preToggle";

Hooks.once("ready", () => {
  if (!game.modules.get("lib-wrapper")?.active) {
    console.warn(`${MODULE_ID} | libWrapper is required for toggle hooks. Feature disabled.`);
    return;
  }

  libWrapper.register(MODULE_ID, "pf1.models.item.BuffModel.prototype._preUpdate", preUpdateWrapper, "WRAPPER");

  console.log(`${MODULE_ID} | Toggle hooks registered.`);
});

/** @this {pf1.models.item.BuffModel} */
async function preUpdateWrapper(wrapped, changed, context, user) {
  const result = await wrapped(changed, context, user);
  if (result === false) return result;

  const newState = changed.system?.active;
  if (newState === undefined) return result;
  if (context.diff === false || context.recursive === false) return result;
  if (context.pf1?.action === "migration") return result;

  const item = this.parent;
  if (!item) return result;
  const reason = context.pf1?.reason ?? null;
  const shared = {};

  try {
    await runCategory(item, CATEGORY_PRE_TOGGLE, { state: newState, reason }, shared);
  } catch (err) {
    console.error(`${MODULE_ID} | preToggle script call failed on "${item.name}":`, err);
    ui.notifications.error(
      `${item.name}: a Pre-Toggle script failed. The buff was still toggled unless a script cancelled it. See the console (F12).`
    );
  }

  if (shared.reject) return false;
  return result;
}

})();
