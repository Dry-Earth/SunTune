# cdt_tool (vendored)

`cdt_tool.c`, `cdt_fdt.c`, `cdt_fdt.h` are taken unmodified from the
[SunTuner](https://github.com/washyda/SunTuner) project at commit
`a49767904d41de1fded691839ad9f57f6a06f05c`, licensed under Apache-2.0.

They implement the CDT partition editor used by `suntune cdt`:

```sh
cc --target=aarch64-linux-android30 -std=gnu11 -O3 -fPIE -pie \
  -Wl,-z,max-page-size=16384 \
  -o cdt_tool cdt_tool.c cdt_fdt.c
```

Supported commands (see `cdt_tool.c` main):

```
cdt_tool status  <dev> [backup]
cdt_tool backup  <dev> <image>
cdt_tool recover <dev> <backup>
cdt_tool enable  <dev> <backup>
cdt_tool restore <dev> <backup> [--fallback-clean|--from-file <image>]
cdt_tool selftest
```

The tool refuses unknown layouts, mismatched backups and out-of-space CDBs.
`enable` writes Platform Key 7 = 1; `restore` puts the original image back.
A journal plus read-back verification is used around the block write.

Do not use this binary on a device whose CDT is not backed up.
