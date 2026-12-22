import { User } from "../../../types/entity-types";
import { DatabaseAPI } from "../db-api";

/** The first user's id, set explicitly so the primary key can refuse a second first user. */
const FIRST_USER_ID = 1;
const FIRST_USER_SQL =
  // the first user is the install's admin
  "insert into user (id, username, password, is_admin) select ?, ?, ?, true from dual where not exists (select 1 from user)";
const DEADLOCK_TRIES = 3;

const codeOf = (err: unknown) => (err as { code?: string } | undefined)?.code;

/** `user` rows. Every value goes through a placeholder. */
export default class UserRepository {
  public static async createUser(username: string, passwordHash: string): Promise<{ insertId: number }> {
    // open sign-up: whoever signs up into an empty install is its admin
    const insertId = await DatabaseAPI.insert(
      "insert into user (username, password, is_admin) select ?, ?, not exists (select 1 from user)",
      [username, passwordHash],
    );
    return { insertId };
  }

  /** Whether the user is the install's admin (the first user; see db/user-admin.sql). */
  public static async isAdmin(id: number): Promise<boolean> {
    const [row] = await DatabaseAPI.query<{ is_admin: number | boolean }>("select is_admin from user where id = ?", [id]);
    return Boolean(row?.is_admin);
  }

  /**
   * Creates the user only if the table is empty, so two sign-ups racing on a fresh install can't
   * both get in. Returns undefined when there already is a user, or another sign-up got there
   * first. Two guards, so the answer doesn't depend on the transaction isolation level:
   * - `where not exists (select 1 from user)` refuses once any user exists, whatever its id
   *   (an install whose first user isn't 1, or whose AUTO_INCREMENT has moved on);
   * - the row always gets id 1, so of two inserts that both saw an empty table, the primary key
   *   lets only one in, and the other fails with ER_DUP_ENTRY. Under READ COMMITTED both do see
   *   an empty table, because the read takes no locks.
   * Under REPEATABLE READ (InnoDB's default) the read takes shared next-key locks instead, and two
   * at once deadlock: MySQL rolls one back, and it runs again after a short random wait. If it
   * loses every round, it checks whether someone else's sign-up got in (then undefined, as for
   * any refusal); only if nobody did does the deadlock error reach the caller (`isDeadlock`).
   */
  public static async createFirstUser(username: string, passwordHash: string): Promise<{ insertId: number } | undefined> {
    for (let attempt = 1; ; attempt++) {
      try {
        const inserted = await DatabaseAPI.modify(FIRST_USER_SQL, [FIRST_USER_ID, username, passwordHash]);
        return inserted ? { insertId: FIRST_USER_ID } : undefined;
      } catch (err) {
        if (codeOf(err) === "ER_DUP_ENTRY") return undefined;
        if (!this.isDeadlock(err)) throw err;
        if (attempt >= DEADLOCK_TRIES) {
          if (await this.hasUsers()) return undefined;
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, Math.random() * 20 * attempt));
      }
    }
  }

  /** MySQL rolled the statement back to break a deadlock; running it again may work. */
  public static isDeadlock(err: unknown) {
    return codeOf(err) === "ER_LOCK_DEADLOCK";
  }

  /** Whether the install has any user. */
  public static async hasUsers(): Promise<boolean> {
    return (await this.findUsers({}, 1)).length > 0;
  }

  public static getPassAndIdForUser(username: string) {
    return DatabaseAPI.query<User>("select password, id from user where username = ?", [username]);
  }

  /** Users matching `id` or `username`, or (neither given) the first `limit` users; never the password. */
  public static findUsers(by: { id?: number; username?: string }, limit = 2) {
    type Row = { id: number; username: string };
    if (by.id !== undefined) return DatabaseAPI.query<Row>("select id, username from user where id = ?", [by.id]);
    if (by.username !== undefined) {
      return DatabaseAPI.query<Row>("select id, username from user where username = ?", [by.username]);
    }
    return DatabaseAPI.query<Row>("select id, username from user order by id limit ?", [limit]);
  }
}
