/**
 * The integration suites sign up throwaway users through POST /user/register, often in a
 * database that already has the install's own user, and some sign up two. The default,
 * SIGN_UP=first-user, would answer 403, so they open sign-up for their own process. Call it at
 * the top of the file, before the first registration; the unit tests cover the other modes.
 */
export const allowSignUps = () => {
  process.env.SIGN_UP = "open";
};
