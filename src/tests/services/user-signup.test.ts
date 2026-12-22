import * as bcrypt from "bcrypt";
import express from "express";
import request from "supertest";
import userRouter from "../../routers/user-router";
import { SIGN_UP_BUSY, SIGN_UP_CLOSED, SIGN_UP_TAKEN, UserService } from "../../services/user-service";

/**
 * Sign-up against an in-memory `user` table that runs the repository's real SQL, so these tests
 * see what UserRepository actually sends, not what a mock was told to return.
 *
 * The model of MySQL (InnoDB), at either isolation level (`state.isolation`):
 * - `id` is the primary key: inserting an id that exists fails with ER_DUP_ENTRY, and an explicit
 *   id moves AUTO_INCREMENT past it, as MySQL does;
 * - REPEATABLE READ (the default): `insert … select … where not exists (select 1 from user)` reads
 *   with shared next-key locks, so its check and insert happen at one moment. When two run at once
 *   on an empty table, each waits for the other's lock to insert, and MySQL rolls one back with
 *   ER_LOCK_DEADLOCK; here the first to resume is the victim;
 * - READ COMMITTED: the read takes no locks. Statements that run at once all read the table
 *   first, then all insert, so all of them see it empty; only the primary key can stop a second.
 * Guarded inserts can be held until a given number have arrived (`together`), which is what "at
 * once" means here. Any other SQL throws, so a change to the repository's SQL has to change this
 * model too.
 */
const db = vi.hoisted(() => {
  type Row = { id: number; username: string; password: string };
  const GUARDED = "insert into user (id, username, password, is_admin) select ?, ?, ?, true from dual where not exists (select 1 from user)";
  const state = {
    isolation: "repeatable-read" as "repeatable-read" | "read-committed",
    rows: [] as Row[],
    /** AUTO_INCREMENT: the id the next insert without one gets. */
    nextId: 1,
    /** The next guarded inserts wait until this many are waiting, then go together (once); 0 = no waiting. */
    together: 0,
    waiting: [] as (() => void)[],
    inFlight: 0,
    victimChosen: false,
    deadlocks: 0,
    duplicates: 0,
    /** Guarded inserts for these usernames always lose the deadlock, as if they lost every round. */
    alwaysVictim: new Set<string>(),
    /** How many times the pre-check saw an empty table. */
    emptyReads: 0,
  };
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
  const fail = (message: string, code: string, errno: number) => Object.assign(new Error(message), { code, errno });
  const deadlock = () => {
    state.deadlocks++;
    return fail("Deadlock found when trying to get lock; try restarting transaction", "ER_LOCK_DEADLOCK", 1213);
  };
  const add = (username: string, password: string, id = state.nextId) => {
    if (state.rows.some((r) => r.id === id)) {
      state.duplicates++;
      throw fail(`Duplicate entry '${id}' for key 'user.PRIMARY'`, "ER_DUP_ENTRY", 1062);
    }
    state.rows.push({ id, username, password });
    state.nextId = Math.max(state.nextId, id + 1);
    return id;
  };
  const query = async (sql: string, params: unknown[] = []) => {
    await tick();
    if (sql === "select id, username from user order by id limit ?") {
      const found = [...state.rows]
        .sort((a, b) => a.id - b.id)
        .slice(0, params[0] as number)
        .map(({ id, username }) => ({ id, username }));
      if (!found.length) state.emptyReads++;
      return found;
    }
    if (sql === "select password, id from user where username = ?") {
      return state.rows.filter((r) => r.username === params[0]).map(({ password, id }) => ({ password, id }));
    }
    throw new Error(`the fake user table doesn't know this SQL: ${sql}`);
  };
  const insert = async (sql: string, params: unknown[] = []) => {
    if (sql !== "insert into user (username, password, is_admin) select ?, ?, not exists (select 1 from user)") {
      throw new Error(`the fake user table doesn't know this SQL: ${sql}`);
    }
    await tick();
    const [username, password] = params as [string, string];
    return add(username, password);
  };
  /** The guarded insert; returns affected rows. */
  const modify = async (sql: string, params: unknown[] = []) => {
    if (sql !== GUARDED) throw new Error(`the fake user table doesn't know this SQL: ${sql}`);
    const [id, username, password] = params as [number, string, string];
    if (state.together) {
      await new Promise<void>((resolve) => {
        state.waiting.push(resolve);
        if (state.waiting.length < state.together) return;
        state.together = 0; // once: a retry goes straight through
        state.waiting.splice(0).forEach((go) => go());
      });
    }
    if (state.isolation === "read-committed") {
      // read without locks; everything released together reads before anything writes
      const empty = state.rows.length === 0;
      await tick();
      if (!empty) return 0;
      add(username, password, id);
      return 1;
    }
    state.inFlight++;
    try {
      // the statements have read the empty table, and hold their shared locks on it
      await tick();
      if (state.alwaysVictim.has(username)) throw deadlock();
      // one victim; the other was already waiting for the victim's lock and goes on
      // (when a racer always loses, it is the victim, so nobody else is picked)
      if (state.inFlight > 1 && state.rows.length === 0 && !state.victimChosen && !state.alwaysVictim.size) {
        state.victimChosen = true;
        throw deadlock();
      }
      if (state.rows.length) return 0;
      add(username, password, id);
      return 1;
    } finally {
      if (--state.inFlight === 0) state.victimChosen = false;
    }
  };
  const reset = () => {
    Object.assign(state, {
      isolation: "repeatable-read",
      rows: [],
      nextId: 1,
      together: 0,
      waiting: [],
      inFlight: 0,
      victimChosen: false,
      deadlocks: 0,
      duplicates: 0,
      alwaysVictim: new Set<string>(),
      emptyReads: 0,
    });
  };
  return { state, add, reset, api: { query, insert, modify, runQuery: vi.fn() } };
});

vi.mock("../../shared/services/db-api", () => ({ DatabaseAPI: db.api }));

const ENV = ["SIGN_UP", "DEPLOYMENT", "JWT_SECRET"];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  db.reset();
  for (const name of ENV) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
  process.env.JWT_SECRET = "test-secret";
});
afterEach(() => {
  for (const name of ENV) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

const app = express().use(express.json()).use("/user", userRouter);
const register = (username: string, password = "Passw0rd9") =>
  request(app).post("/user/register").send({ username, password });
const login = (username: string, password = "Passw0rd9") =>
  request(app).post("/user/login").send({ username, password });

describe("sign-up, first-user (the self-hosted default)", () => {
  it("lets the first user in and refuses the second with 403", async () => {
    const first = await register("alice");
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ message: "Successfully created user alice", id: 1 });

    const second = await register("mallory");
    expect(second.status).toBe(403);
    expect(second.body).toEqual({ statusCode: 403, message: SIGN_UP_TAKEN });
    expect(db.state.rows.map((r) => r.username)).toEqual(["alice"]);
  });

  it("two sign-ups at once on an empty table: exactly one gets in", async () => {
    const results = await Promise.allSettled([
      UserService.register("alice", "Passw0rd9"),
      UserService.register("mallory", "Passw0rd9"),
    ]);
    // both passed the early check before either inserted: the race window was really there
    expect(db.state.emptyReads).toBe(2);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.filter((r) => r.status === "rejected");
    expect(refused).toHaveLength(1);
    expect((refused[0] as PromiseRejectedResult).reason).toMatchObject({ statusCode: 403, message: SIGN_UP_TAKEN });
    expect(db.state.rows).toHaveLength(1);
  });

  it("two guarded inserts at the same moment: MySQL's deadlock victim runs again and is refused", async () => {
    db.state.together = 2;
    const answers = await Promise.all([register("alice"), register("mallory")]);
    expect(db.state.deadlocks).toBe(1);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 403]);
    expect(db.state.rows).toHaveLength(1);
  });

  it("ten at once over HTTP: one user", async () => {
    const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => register(`user${i}`)));
    expect(answers.filter((a) => a.status === 200)).toHaveLength(1);
    expect(answers.filter((a) => a.status === 403)).toHaveLength(9);
    expect(db.state.rows).toHaveLength(1);
  });

  it("an existing install's user still logs in, and nobody else can sign up", async () => {
    db.add("kiran", await bcrypt.hash("Passw0rd9", 4));
    const res = await login("kiran");
    expect(res.status).toBe(200);
    expect(res.body.user).toBe("kiran");
    expect(typeof res.body.token).toBe("string");
    expect((await register("mallory")).status).toBe(403);
  });

  it("an install that already has several users: they all still log in", async () => {
    db.add("kiran", await bcrypt.hash("Passw0rd9", 4));
    db.add("second", await bcrypt.hash("Passw0rd8", 4));
    expect((await login("kiran")).status).toBe(200);
    expect((await login("second", "Passw0rd8")).status).toBe(200);
    expect((await register("third")).status).toBe(403);
  });
});

describe("sign-up, first-user, whatever the isolation level", () => {
  it("READ COMMITTED: two at once both see an empty table; the primary key lets one in, the other gets 403", async () => {
    db.state.isolation = "read-committed";
    db.state.together = 2;
    const answers = await Promise.all([register("alice"), register("mallory")]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 403]);
    expect(answers.find((a) => a.status === 403)?.body).toEqual({ statusCode: 403, message: SIGN_UP_TAKEN });
    expect(db.state.duplicates).toBe(1);
    expect(db.state.rows).toHaveLength(1);
  });

  it("READ COMMITTED: ten at once give one user, and nine 403s", async () => {
    db.state.isolation = "read-committed";
    db.state.together = 10;
    const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => register(`user${i}`)));
    expect(answers.filter((a) => a.status === 200)).toHaveLength(1);
    expect(answers.filter((a) => a.status === 403)).toHaveLength(9);
    expect(db.state.duplicates).toBe(9);
    expect(db.state.rows.map((r) => r.id)).toEqual([1]);
  });

  it("a sign-up that loses every deadlock round gets 403, not 500, once the other one is in", async () => {
    db.state.together = 2;
    db.state.alwaysVictim.add("mallory");
    const [alice, mallory] = await Promise.all([register("alice"), register("mallory")]);
    expect(alice.status).toBe(200);
    expect(mallory.status).toBe(403);
    expect(mallory.body).toEqual({ statusCode: 403, message: SIGN_UP_TAKEN });
    expect(db.state.deadlocks).toBeGreaterThanOrEqual(3);
  });

  it("if nobody got in after every deadlock round, 503 (try again), still not 500", async () => {
    db.state.alwaysVictim.add("mallory");
    const res = await register("mallory");
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ statusCode: 503, message: SIGN_UP_BUSY });
    expect(db.state.rows).toHaveLength(0);
  });

  it("an install whose only user isn't id 1 (AUTO_INCREMENT moved on) refuses sign-up", async () => {
    for (const isolation of ["repeatable-read", "read-committed"] as const) {
      db.reset();
      db.state.isolation = isolation;
      db.state.nextId = 7;
      db.add("kiran", await bcrypt.hash("Passw0rd9", 4));
      expect((await register("mallory")).status, isolation).toBe(403);
      expect((await login("kiran")).status, isolation).toBe(200);
      expect(db.state.rows.map((r) => r.id)).toEqual([7]);
    }
  });

  it("an emptied install, AUTO_INCREMENT past 1: the first user is id 1 again, and open sign-up carries on after the counter", async () => {
    db.state.nextId = 50;
    const first = await register("alice");
    expect(first.body.id).toBe(1);
    process.env.SIGN_UP = "open";
    const next = await register("bob");
    expect(next.body.id).toBe(50);
  });
});

describe("sign-up, other modes", () => {
  it("open: everyone gets in, with ids from AUTO_INCREMENT (after a first user's explicit id 1)", async () => {
    const first = await register("alice");
    expect(first.body.id).toBe(1);
    process.env.SIGN_UP = "open";
    const answers = [await register("bob"), await register("carol")];
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    expect(answers.map((a) => a.body.id)).toEqual([2, 3]);
    expect(db.state.rows.map((r) => r.username)).toEqual(["alice", "bob", "carol"]);
  });

  it("closed (the hosted default): nobody, even on an empty table; login still works", async () => {
    process.env.DEPLOYMENT = "hosted";
    const res = await register("alice");
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ statusCode: 403, message: SIGN_UP_CLOSED });
    expect(db.state.rows).toHaveLength(0);

    db.add("operator", await bcrypt.hash("Passw0rd9", 4));
    expect((await login("operator")).status).toBe(200);
  });
});
