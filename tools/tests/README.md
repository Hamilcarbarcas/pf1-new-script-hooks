# Tests

These need a real combat or a real item, so they all run in a live world:

```sh
cd ../../tools/quench && node run.mjs quench-tests.mod.pf1-new-script-hooks --modules ours --name pf1-new-script-hooks
```

| File | Covers |
| --- | --- |
| `tools/quench/module/mods/pf1-new-script-hooks.mjs` | Script calls run in order and at the right moment, and cancel what they should |
