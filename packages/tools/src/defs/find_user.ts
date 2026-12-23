import { getUser } from "sleeper";
import { z } from "zod";
import { defineTool, ok } from "../types.js";
import { asObject } from "../util.js";

export const findUser = defineTool({
  name: "find_user",
  description:
    "Looks up a Sleeper account by username and returns its user_id and display name. Use this first when the person gives a username and you need a user_id for list_user_leagues.",
  input: z.object({ username: z.string().describe("The Sleeper username, e.g. 'someone'.") }),
  async run({ username }, ctx) {
    const u = asObject<{ user_id: string; display_name: string }>(await getUser(ctx.src, username), "user");
    return ok({ user_id: u.user_id, display_name: u.display_name });
  },
});
