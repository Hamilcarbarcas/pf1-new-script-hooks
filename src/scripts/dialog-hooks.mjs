/*
 * Dialog Hooks
 *
 * Fires three awaited hooks around PF1's attack dialog (ActionUse#promptUse):
 *  - pf1PreAttackDialog(actionUse, promises)
 *  - pf1AttackDialogResolved(actionUse, config, promises)
 *  - pf1PostAttackDialog(actionUse, config, promises)
 *
 * `config` is the live `actionUse.shared.config`: the options PF1 will apply
 * (powerAttack, haste, areaTemplate, dice...). It is always filled, also when the
 * dialog was skipped. Change it in place; never replace it.
 *
 * PF1 v12 has no awaited hook before its dialog, which is why these stay. The
 * `promises` array lets async handlers push promises that are awaited (all of
 * them, settled) before the use continues. Sync handlers can ignore it.
 *
 * They also fire when the dialog is skipped (shift-click, the "skip action
 * prompt" setting, or `skipDialog: true`). PF1's process() calls promptUse only
 * when the dialog will show, so the generateAttacks wrapper, which runs right
 * before that check, lets it through and remembers the skip; the promptUse
 * wrapper puts the option back before anything else reads it and honors the
 * skip after the pre hook.
 *
 * Pre-Activate API (on `shared`, i.e. actionUse.shared):
 *  - shared.reject = true      Cancels the use. No dialog, nothing spent.
 *  - shared.skipDialog = true  Skips the dialog; the use continues with defaults.
 *                              On a skipped use it is already true; setting it
 *                              false there shows the dialog after all.
 *
 * pf1AttackDialogResolved fires before pf1PostAttackDialog. Setting
 * shared.reject there aborts the use the way closing the dialog does: no
 * Pre-Use, no charge deduction, no card. A module that defers a use splits it
 * here, with the options chosen but nothing yet spent or rolled.
 *
 * Resuming a use whose options were chosen earlier:
 *  - shared.resumeConfig = {...}  A copy of a previous use's shared.config, set
 *                              by `pf1.action.init` at the latest. It is copied
 *                              into shared.config before PF1 builds the attacks
 *                              (haste, Rapid Shot and Manyshot come from it).
 *                              pf1PreAttackDialog, the dialog and
 *                              pf1AttackDialogResolved are skipped;
 *                              pf1PostAttackDialog fires, so Pre-Use runs again
 *                              and Pre-Activate does not. Ammo picked in a
 *                              dialog lives on the attacks, not in the config.
 *
 * pf1-sequential-attacks: the hooks fire once, on the use whose options it captures. Its rolls
 * of single attacks repeat those options, and its Edit Options and preset dialogs use nothing,
 * so none of them fires here.
 */

(() => {
"use strict";

const MODULE_ID = "pf1-new-script-hooks";

/** @type {WeakMap<ActionUse, {skip: boolean, original: boolean|undefined}>} */
const pending = new WeakMap();

Hooks.once("ready", () => {
  if (!game.modules.get("lib-wrapper")?.active) {
    console.warn(`${MODULE_ID} | libWrapper is required. Feature disabled.`);
    return;
  }

  libWrapper.register(MODULE_ID, "pf1.components.ActionUse.prototype.generateAttacks", generateAttacksWrapper, "WRAPPER");
  libWrapper.register(MODULE_ID, "pf1.components.ActionUse.prototype.promptUse", promptUseWrapper, "MIXED");

  console.log(`${MODULE_ID} | Dialog hooks registered.`);
});

/** A use pf1-sequential-attacks makes from options already chosen, or only to choose some. */
function isSequencePart(actionUse) {
  const marker = actionUse.shared.useOptions.sequentialAttacks;
  return !!(marker?.step || marker?.edit || marker?.preset);
}

/** Fire a hook with a promises array and await what its listeners pushed. */
async function fireAwaited(hookName, ...args) {
  const promises = [];
  try {
    Hooks.callAll(hookName, ...args, promises);
  } catch (err) {
    console.error(`${MODULE_ID} | Error in ${hookName} hook:`, err);
  }
  if (!promises.length) return;
  for (const outcome of await Promise.allSettled(promises)) {
    if (outcome.status === "rejected") console.error(`${MODULE_ID} | A ${hookName} listener failed:`, outcome.reason);
  }
}

/**
 * Last step before process() decides whether to prompt. Applies a resumed
 * config first, then steers process() into promptUse even for a skipped use.
 * In process() the two calls are adjacent, so nothing else sees the change.
 *
 * @this {ActionUse}
 */
function generateAttacksWrapper(wrapped, ...args) {
  if (isSequencePart(this)) return wrapped(...args);
  const { shared } = this;
  if (shared.resumeConfig) Object.assign(shared.config, foundry.utils.deepClone(shared.resumeConfig));
  const result = wrapped(...args);
  pending.set(this, { skip: !this._shouldShowDialog, original: shared.useOptions.skipDialog });
  shared.useOptions.skipDialog = false;
  return result;
}

/**
 * A listener or script asked to skip a dialog PF1 meant to show. Make the rest
 * of the use behave as a skipped one: applyConfig reads the option for attack
 * selection and ammo, and the constructor prepared a full attack and the
 * template choice for a dialog.
 *
 * @param {ActionUse} actionUse
 */
function lateSkip(actionUse) {
  const { shared, action } = actionUse;
  shared.useOptions.skipDialog = true;
  if (shared.useOptions.fullAttack === false) shared.config.fullAttack = false;
  // PF1 applies its quick-roll template setting only to uses skipped from the start
  // (constructor). Apply it here too, unless the caller passed `areaTemplate` or a
  // listener already turned the template off.
  const callerChose = typeof shared.useOptions.areaTemplate === "boolean";
  if (action.hasTemplate && shared.config.areaTemplate === true && !callerChose) {
    shared.config.areaTemplate = game.settings.get("pf1", "placeMeasureTemplateOnQuickRolls");
  }
}

/**
 * @this {ActionUse}
 * @returns {Promise<boolean>} False cancels the use, as PF1's own result does.
 */
async function promptUseWrapper(wrapped, ...args) {
  if (isSequencePart(this)) return wrapped(...args);
  const { shared } = this;
  const entry = pending.get(this);
  pending.delete(this);
  // Put the caller's option back before applyConfig reads it.
  if (entry) shared.useOptions.skipDialog = entry.original;
  const skipped = entry?.skip === true;

  if (!shared.resumeConfig) {
    if (skipped) shared.skipDialog = true;

    await fireAwaited("pf1PreAttackDialog", this);
    if (shared.reject) {
      console.log(`${MODULE_ID} | Use cancelled by a Pre-Activate script or listener.`);
      return false;
    }

    if (shared.skipDialog) {
      if (!skipped) lateSkip(this);
    } else {
      // A listener cleared the skip: the dialog shows, and the use counts as prompted.
      if (skipped) shared.useOptions.skipDialog = false;
      if ((await wrapped(...args)) === false) return false;
    }

    await fireAwaited("pf1AttackDialogResolved", this, shared.config);
    if (shared.reject) return false;
  }

  await fireAwaited("pf1PostAttackDialog", this, shared.config);
  return !shared.reject;
}

})();
