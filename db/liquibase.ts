/**
 * Runs Liquibase against the database in .env: `update`, `scorch` (drop everything) or
 * `clearCheckSums`.
 *
 * It runs the Liquibase that node-liquibase bundles, but not through node-liquibase's runner,
 * which puts the password on the command line (visible to every process on the machine) and
 * prints that command. The connection settings go in a temporary defaults file that only this
 * user can read, deleted afterwards.
 */
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import dotenv from "dotenv";

dotenv.config({ quiet: true });

const COMMANDS: Record<string, string> = { update: "update", scorch: "dropAll", clearCheckSums: "clearCheckSums" };

/** A value for a Java .properties file: backslashes escaped, and line breaks, which would end it. */
const property = (value: string) => value.replace(/\\/g, "\\\\").replace(/\r/g, "\\r").replace(/\n/g, "\\n");

const run = async (command: string): Promise<number> => {
  const { DB_HOST, DB_SCHEMA_NAME, DB_USER, DB_PASSWORD } = process.env;
  const url = `jdbc:mysql://${DB_HOST || "localhost"}:3306/${DB_SCHEMA_NAME || "new_schema"}?serverTimezone=UTC`;
  const settings = {
    changeLogFile: "db/changelog.xml",
    url,
    username: DB_USER ?? "",
    password: DB_PASSWORD ?? "",
    classpath: "db/mysql-connector-j-8.0.33.jar",
  };
  const liquibase = path.join(path.dirname(require.resolve("node-liquibase")), "liquibase", "liquibase");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "liquibase-"));
  const defaults = path.join(dir, "liquibase.properties");
  try {
    fs.writeFileSync(
      defaults,
      Object.entries(settings).map(([key, value]) => `${key}=${property(value)}`).join("\n") + "\n",
      { mode: 0o600 },
    );
    console.log(`Running Liquibase ${command} on ${url} as ${settings.username || "(no user)"}...`);
    return await new Promise<number>((resolve, reject) => {
      const child = spawn(liquibase, [`--defaultsFile=${defaults}`, command], { stdio: "inherit" });
      child.on("error", reject);
      child.on("exit", (code) => resolve(code ?? 1));
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

const command = COMMANDS[process.argv[2] ?? ""];
if (!command) {
  console.error(`Usage: liquibase.ts ${Object.keys(COMMANDS).join(" | ")}`);
  process.exit(2);
}
run(command).then(
  (code) => process.exit(code),
  (err) => {
    console.error(`Liquibase failed to start: ${err?.message ?? err}`);
    process.exit(1);
  },
);
