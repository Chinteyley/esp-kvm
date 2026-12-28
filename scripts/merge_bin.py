"""Post-build script for PlatformIO: creates a single merged factory binary at
.pio/build/<env>/firmware-merged.bin for ESP Web Tools / 1-click flashing at 0x0.
"""

Import("env")
import os
import subprocess


def build_merged_bin(source, target, env):
    build_dir = env.subst("$BUILD_DIR")
    platform = env.PioPlatform()
    esptool_py = os.path.join(platform.get_package_dir("tool-esptoolpy"), "esptool.py")
    framework_dir = platform.get_package_dir("framework-arduinoespressif32")
    boot_app0 = os.path.join(framework_dir, "tools", "partitions", "boot_app0.bin")

    bootloader = os.path.join(build_dir, "bootloader.bin")
    partitions = os.path.join(build_dir, "partitions.bin")
    firmware = os.path.join(build_dir, "firmware.bin")
    merged = os.path.join(build_dir, "firmware-merged.bin")

    flash_mode = env.BoardConfig().get("build.flash_mode", "dio")
    flash_freq = env.BoardConfig().get("build.f_flash", "80000000L")
    freq_str = "80m" if str(flash_freq).startswith("80") else "40m"
    flash_size = env.BoardConfig().get("upload.flash_size", "4MB")

    cmd = [
        env.subst("$PYTHONEXE"),
        esptool_py,
        "--chip",
        "esp32s3",
        "merge_bin",
        "-o",
        merged,
        "--flash_mode",
        flash_mode,
        "--flash_freq",
        freq_str,
        "--flash_size",
        flash_size,
        "0x0000",
        bootloader,
        "0x8000",
        partitions,
        "0xe000",
        boot_app0,
        "0x10000",
        firmware,
    ]
    print(f"[merge_bin] Generating {merged}...")
    subprocess.check_call(cmd)
    print(f"[merge_bin] Ready: {merged} ({os.path.getsize(merged)} bytes)")


# A firmware.bin copied from the build cache would skip the step below
env.NoCache(env.File("$BUILD_DIR/${PROGNAME}.bin"))
env.AddPostAction("$BUILD_DIR/${PROGNAME}.bin", build_merged_bin)
