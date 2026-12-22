import { DatabaseAPI } from "../db-api";

/** Names of the settings the admin can change in the app (`app_setting.name`). */
export type AppSettingName = "market_data_provider";

/** `app_setting` rows: install-wide settings changed in the app, which override `.env`. */
export default class AppSettingRepository {
  static async get(name: AppSettingName): Promise<string | undefined> {
    const [row] = await DatabaseAPI.query<{ value: string }>("select value from app_setting where name = ?", [name]);
    return row?.value;
  }

  static async set(name: AppSettingName, value: string, userId: number, now = Date.now()): Promise<void> {
    await DatabaseAPI.modify(
      "insert into app_setting (name, value, updated_at, updated_by) values (?, ?, ?, ?) " +
        "on duplicate key update value = values(value), updated_at = values(updated_at), updated_by = values(updated_by)",
      [name, value, now, userId],
    );
  }
}
