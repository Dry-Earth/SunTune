# SPDX-License-Identifier: GPL-2.0-only
obj-m += scmi_probe.o

# protocols.h lives in the SCMI core directory and is not on the default
# include path for external modules.
ccflags-y += -I$(srctree)/drivers/firmware/arm_scmi
