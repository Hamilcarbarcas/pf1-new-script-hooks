/**
 * Item scripts for players on Foundry v14.
 *
 * PF1 runs a script call through a temporary Macro made by the user who runs it. Up to v13 a macro's
 * author owned it; v14 dropped that, so the macro refuses everyone but a GM. This gives its author the
 * permission back. Macro documents in the world and in compendiums keep their own.
 */

const MODULE_ID = "pf1-new-script-hooks";

Hooks.once("setup", () => {
  if (!game.modules.get("lib-wrapper")?.active) return;
  libWrapper.register(MODULE_ID, "pf1.models.components.ScriptCall.prototype.getDelegate", async function (wrapped, ...args) {
    const macro = await wrapped(...args);
    if (macro && !macro.id && macro._source.author === game.user.id && !macro.canExecute) {
      macro.updateSource({ [`ownership.${game.user.id}`]: CONST.DOCUMENT_OWNERSHIP_LEVELS.LIMITED });
    }
    return macro;
  }, "WRAPPER");
});
