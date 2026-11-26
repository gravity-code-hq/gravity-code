import { stripAppImageRuntimeEnv } from "./gravity-env.js";

// Daemon configuration inputs. General provider credentials and executable/runtime
// controls remain available to managed launches and their agent processes.
export const DAEMON_SETTING_ENV_KEYS = [
  "MCP_DEBUG",
  "OPENAI_STT_BASE_URL",
  "OPENAI_TTS_BASE_URL",
  "GRAVITY_ALLOWED_HOSTS",
  "GRAVITY_APP_BASE_URL",
  "GRAVITY_CORS_ORIGINS",
  "GRAVITY_DICTATION_ENABLED",
  "GRAVITY_DICTATION_LANGUAGE",
  "GRAVITY_DICTATION_LOCAL_STT_MODEL",
  "GRAVITY_DICTATION_STT_PROVIDER",
  "GRAVITY_GIT_CONCURRENCY",
  "GRAVITY_GIT_MAX_PROCESSES_PER_SECOND",
  "GRAVITY_GIT_MAX_PROCESS_CONCURRENCY",
  "GRAVITY_HOSTNAMES",
  "GRAVITY_LISTEN",
  "GRAVITY_LOCAL_MODELS_DIR",
  "GRAVITY_LOG",
  "GRAVITY_LOG_CONSOLE_FORMAT",
  "GRAVITY_LOG_CONSOLE_LEVEL",
  "GRAVITY_LOG_FILE_LEVEL",
  "GRAVITY_LOG_FILE_PATH",
  "GRAVITY_LOG_FILE_ROTATE_COUNT",
  "GRAVITY_LOG_FILE_ROTATE_SIZE",
  "GRAVITY_LOG_FORMAT",
  "GRAVITY_LOG_LEVEL",
  "GRAVITY_LOG_ROTATE_COUNT",
  "GRAVITY_LOG_ROTATE_SIZE",
  "GRAVITY_PASSWORD",
  "GRAVITY_RELAY_ENABLED",
  "GRAVITY_RELAY_ENDPOINT",
  "GRAVITY_RELAY_PUBLIC_ENDPOINT",
  "GRAVITY_RELAY_PUBLIC_USE_TLS",
  "GRAVITY_RELAY_USE_TLS",
  "GRAVITY_SERVICE_PROXY_ENABLED",
  "GRAVITY_SERVICE_PROXY_LISTEN",
  "GRAVITY_SERVICE_PROXY_PUBLIC_BASE_URL",
  "GRAVITY_TRUSTED_PROXIES",
  "GRAVITY_VOICE_LANGUAGE",
  "GRAVITY_VOICE_LLM_PROVIDER",
  "GRAVITY_VOICE_LOCAL_STT_MODEL",
  "GRAVITY_VOICE_LOCAL_TTS_MODEL",
  "GRAVITY_VOICE_LOCAL_TTS_SPEAKER_ID",
  "GRAVITY_VOICE_LOCAL_TTS_SPEED",
  "GRAVITY_VOICE_MODE_ENABLED",
  "GRAVITY_VOICE_STT_PROVIDER",
  "GRAVITY_VOICE_TTS_PROVIDER",
  "GRAVITY_VOICE_TURN_DETECTION_PROVIDER",
  "GRAVITY_WEB_UI_DIST_DIR",
  "GRAVITY_WEB_UI_ENABLED",
  "PORT",
  "STT_CONFIDENCE_THRESHOLD",
  "STT_MODEL",
  "TTS_MODEL",
  "TTS_VOICE",
] as const;

const CONFIG_CONTEXT_ENV_KEYS = [
  "GRAVITY_NODE_ENV",
  "GRAVITY_DESKTOP_MANAGED",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_STT_API_KEY",
  "OPENAI_TTS_API_KEY",
] as const;

export function configurationEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    [...DAEMON_SETTING_ENV_KEYS, ...CONFIG_CONTEXT_ENV_KEYS].map((key) => [key, env[key]]),
  );
}

export function daemonLaunchEnvironment(input: {
  env: NodeJS.ProcessEnv;
  home: string;
  mode: "managed" | "deployment";
  desktopManaged?: boolean;
  platform?: NodeJS.Platform;
}): NodeJS.ProcessEnv {
  const env = { ...input.env };
  if (input.mode === "managed") {
    for (const key of DAEMON_SETTING_ENV_KEYS) delete env[key];
  }
  delete env.GRAVITY_HOST;
  delete env.GRAVITY_DESKTOP_MANAGED;
  stripAppImageRuntimeEnv(env, { platform: input.platform });
  env.GRAVITY_HOME = input.home;
  if (input.desktopManaged) env.GRAVITY_DESKTOP_MANAGED = "1";
  return env;
}
