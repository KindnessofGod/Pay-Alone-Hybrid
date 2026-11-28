// The app-command sentences the Live model is given (kept apart so livepay.ts and commands.ts do not import each other).
/** Short, for the Live system instruction. */
export const COMMANDS_INSTRUCTION =
  "Besides paying, you can run app commands with the app_command tool: what_is_left, read_last_receipt, say_pay_code, set_language, set_speed (slow, normal, fast), set_app_limit (the weekly limit for this app, in naira, as said), help, open_history, open_settings. " +
  "Call app_command right away when the person asks for one of these. Then say nothing more: the app speaks the answer itself. For set_app_limit the person must approve it on the app. " +
  "If the person asks what you can do, tell them they can ask what is left, hear the last receipt or the pay code, change the language, speak slower or faster, set a weekly limit, open the history or the settings, or pay someone.";
