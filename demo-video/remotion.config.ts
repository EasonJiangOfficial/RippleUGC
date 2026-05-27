import { Config } from "@remotion/cli/config";

// 1920x1080 H.264 8 Mbps as specified in SHOOTING_PLAN.md
Config.setVideoImageFormat("jpeg");
Config.setCodec("h264");
Config.setPixelFormat("yuv420p");
Config.setOverwriteOutput(true);
Config.setEntryPoint("./src/index.ts");
