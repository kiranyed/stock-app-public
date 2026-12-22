import { DatabaseAPI } from "../../../shared/services/db-api";
import UserRepository from "../../../shared/services/repos/user-repository";
import type { Mock } from "vitest";

vi.mock("../../../shared/services/db-api");

const EVIL = "x'; drop table user; --";

describe("UserRepository", () => {
  it("creates a user with placeholders and returns the id", async () => {
    (DatabaseAPI.insert as Mock).mockResolvedValue(5);
    await expect(UserRepository.createUser(EVIL, "hash")).resolves.toEqual({ insertId: 5 });
    expect(DatabaseAPI.insert).toHaveBeenCalledWith("insert into user (username, password, is_admin) select ?, ?, not exists (select 1 from user)", [EVIL, "hash"]);
  });

  it("reads whether a user is the admin", async () => {
    (DatabaseAPI.query as Mock).mockResolvedValueOnce([{ is_admin: 1 }]).mockResolvedValueOnce([{ is_admin: 0 }]).mockResolvedValueOnce([]);
    await expect(UserRepository.isAdmin(1)).resolves.toBe(true);
    await expect(UserRepository.isAdmin(2)).resolves.toBe(false);
    await expect(UserRepository.isAdmin(99)).resolves.toBe(false);
    expect(DatabaseAPI.query).toHaveBeenCalledWith("select is_admin from user where id = ?", [1]);
  });

  describe("createFirstUser", () => {
    const GUARDED =
      "insert into user (id, username, password, is_admin) select ?, ?, ?, true from dual where not exists (select 1 from user)";
    const mysqlError = (code: string, errno: number) => Object.assign(new Error(code), { code, errno });
    const deadlock = () => mysqlError("ER_LOCK_DEADLOCK", 1213);
    beforeEach(() => {
      vi.mocked(DatabaseAPI.modify).mockReset();
      vi.mocked(DatabaseAPI.query).mockReset();
    });

    it("checks and inserts in one statement, as id 1, with placeholders", async () => {
      vi.mocked(DatabaseAPI.modify).mockResolvedValue(1);
      await expect(UserRepository.createFirstUser(EVIL, "hash")).resolves.toEqual({ insertId: 1 });
      expect(DatabaseAPI.modify).toHaveBeenCalledTimes(1);
      expect(DatabaseAPI.modify).toHaveBeenCalledWith(GUARDED, [1, EVIL, "hash"]);
    });

    it("returns undefined when the statement inserted no row (there already is a user)", async () => {
      vi.mocked(DatabaseAPI.modify).mockResolvedValue(0);
      await expect(UserRepository.createFirstUser("bob", "hash")).resolves.toBeUndefined();
    });

    it("returns undefined on ER_DUP_ENTRY: another sign-up took id 1 first (READ COMMITTED)", async () => {
      vi.mocked(DatabaseAPI.modify).mockRejectedValue(mysqlError("ER_DUP_ENTRY", 1062));
      await expect(UserRepository.createFirstUser("bob", "hash")).resolves.toBeUndefined();
      expect(DatabaseAPI.modify).toHaveBeenCalledTimes(1);
    });

    it("runs again when MySQL picks it as a deadlock victim", async () => {
      vi.mocked(DatabaseAPI.modify).mockRejectedValueOnce(deadlock()).mockResolvedValueOnce(0);
      await expect(UserRepository.createFirstUser("bob", "hash")).resolves.toBeUndefined();
      expect(DatabaseAPI.modify).toHaveBeenCalledTimes(2);
    });

    it("after 3 deadlocks, refuses if someone else got in, and rethrows only if nobody did", async () => {
      vi.mocked(DatabaseAPI.modify).mockRejectedValue(deadlock());
      vi.mocked(DatabaseAPI.query).mockResolvedValueOnce([{ id: 1, username: "alice" }]);
      await expect(UserRepository.createFirstUser("bob", "hash")).resolves.toBeUndefined();
      expect(DatabaseAPI.modify).toHaveBeenCalledTimes(3);

      vi.mocked(DatabaseAPI.query).mockResolvedValueOnce([]);
      const err = await UserRepository.createFirstUser("bob", "hash").catch((e) => e);
      expect(UserRepository.isDeadlock(err)).toBe(true);
      expect(DatabaseAPI.modify).toHaveBeenCalledTimes(6);
    });

    it("doesn't retry other errors", async () => {
      vi.mocked(DatabaseAPI.modify).mockRejectedValue(mysqlError("PROTOCOL_CONNECTION_LOST", 0));
      await expect(UserRepository.createFirstUser("bob", "hash")).rejects.toThrow("PROTOCOL_CONNECTION_LOST");
      expect(DatabaseAPI.modify).toHaveBeenCalledTimes(1);
    });
  });

  it("hasUsers reads at most one row, never the password", async () => {
    (DatabaseAPI.query as Mock).mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 1, username: "a" }]);
    await expect(UserRepository.hasUsers()).resolves.toBe(false);
    await expect(UserRepository.hasUsers()).resolves.toBe(true);
    expect(DatabaseAPI.query).toHaveBeenLastCalledWith("select id, username from user order by id limit ?", [1]);
  });

  it("looks a user up by name with a placeholder (the login query)", async () => {
    (DatabaseAPI.query as Mock).mockResolvedValue([{ password: "hash", id: 1 }]);
    await expect(UserRepository.getPassAndIdForUser(EVIL)).resolves.toEqual([{ password: "hash", id: 1 }]);
    expect(DatabaseAPI.query).toHaveBeenCalledWith("select password, id from user where username = ?", [EVIL]);
  });

  it("finds users by id, by name, or the first few, never reading the password", async () => {
    (DatabaseAPI.query as Mock).mockResolvedValue([]);
    await UserRepository.findUsers({ id: 3 });
    expect(DatabaseAPI.query).toHaveBeenLastCalledWith("select id, username from user where id = ?", [3]);
    await UserRepository.findUsers({ username: EVIL });
    expect(DatabaseAPI.query).toHaveBeenLastCalledWith("select id, username from user where username = ?", [EVIL]);
    await UserRepository.findUsers({}, 2);
    expect(DatabaseAPI.query).toHaveBeenLastCalledWith("select id, username from user order by id limit ?", [2]);
  });
});
