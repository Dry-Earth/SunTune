#!/system/bin/sh
# SPDX-License-Identifier: Apache-2.0
# KernelSU / APatch action button: print the analysis report.

MODDIR=${0%/*}
"$MODDIR/bin/suntune" analyze
