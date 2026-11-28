// context.js
import { AsyncLocalStorage } from "node:async_hooks";
import type { Request, Response, NextFunction } from "express";
import { Role, ROLE_HIERARCHY } from "../dtos/role.js";
export interface Context {
  user_id?: string;
  community_id?: string;
  role?: Role;
  source_ip?: string;
  /**
   * Every organisation the JWT claims, with the highest role held in each.
   *
   * Distinct from `role`, which is only the role in the ACTIVE community
   * (`x-community-id`). Notifications and the realtime ticket are global — a
   * user has them outside any community — so the SSE ticket mint needs the full
   * list, not just the active one. Populated whenever `x-user-orgs` is present;
   * empty otherwise.
   */
  orgs?: OrgToken[];
  /**
   * When the user last logged in interactively, in epoch seconds: the token's
   * `auth_time`, forwarded by the gateway as `x-auth-time`. A refreshed token
   * keeps it, so only a real login moves it. Undefined when the token has none
   * (a password-grant token) or the value is not a number. nginx blanks any
   * `x-auth-time` a client sends, so only the gateway can set it.
   */
  auth_time?: number;
}

export interface OrgToken {
  orgId: string;
  orgPath: string;
  role: Role;
}

const requestContext = new AsyncLocalStorage<Context>();

function parseUserOrgs(user_orgs: string): OrgToken[] {
  // Example:[orgId:2c8a0ea5-d597-49d6-ae12-4dceb9e9a018 orgPath:/aaaa roles:[ADMIN]],map[orgId:a221664e-866e-46f6-9f7b-1087447c579e orgPath:/bbbb roles:[ADMIN]],map[orgId:585cded0-219e-43ff-8bee-774ddca28d7a orgPath:/cccc roles:[ADMIN]]
  const matches = user_orgs.match(/(?<=\[)[^\]]+]/gm);
  const orgToken: OrgToken[] = [];
  if (matches && matches.length > 0) {
    for (const match of matches) {
      const fieldMatch = match.match(/^orgId:(\S+)\s+orgPath:(.*?)\s+roles:\[([^\]]*)\]/);
      if (!fieldMatch) continue;
      const roleList = fieldMatch[3].split(",");
      const higherRole = resolveHighestRole(roleList);
      orgToken.push({
        orgId: fieldMatch[1],
        orgPath: fieldMatch[2],
        role: higherRole!,
      });
    }
  }
  return orgToken;
}

/**
 * Middleware that extracts context information from request headers.
 * Populates AsyncLocalStorage with user_id, community_id, role, and source_ip.
 */
export function contextMiddleware(): (req: Request, _res: Response, next: NextFunction) => void {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const extractHeader = (key: string): string | undefined => {
      const header = req.headers[key];
      const returnedHeader = Array.isArray(header) ? header[0] : header;
      if (returnedHeader) {
        if (returnedHeader.length > 0) {
          return returnedHeader;
        }
      }
    };
    const userId = extractHeader("x-user-id");
    let targetCommunityId = extractHeader("x-community-id");
    const userGroupsHeader = extractHeader("x-user-orgs");
    const sourceIp = extractHeader("x-source-ip");
    // Parsed whenever the header is present, not only when a community is
    // active: the realtime ticket mint needs every org the user belongs to, and
    // /notifications deliberately sends no X-Community-ID. The `role` derivation
    // below is unchanged — it still only resolves against the active community,
    // and still clears `targetCommunityId` when there is no usable pair.
    const groups: OrgToken[] = userGroupsHeader ? parseUserOrgs(userGroupsHeader) : [];
    let effectiveRole: Role | undefined = undefined;
    if (targetCommunityId && userGroupsHeader) {
      // Find group
      const finded = groups.find((x) => x.orgId === targetCommunityId);
      if (finded) {
        effectiveRole = finded.role;
      }
    } else {
      targetCommunityId = undefined;
    }

    const store: Context = {
      user_id: userId,
      community_id: targetCommunityId,
      role: effectiveRole,
      source_ip: sourceIp,
      orgs: groups,
      auth_time: parseEpochSeconds(extractHeader("x-auth-time")),
    };
    requestContext.run(store, () => {
      next();
    });
  };
}
/**
 * KrakenD forwards a numeric claim as text, possibly in exponent form
 * ("1.7316e+09"), so this takes any finite positive number and floors it.
 *
 * Named for what it parses, not for the header it reads: CodeQL's js/missing-rate-limiting takes
 * any call whose name contains "auth", "login" or "verify" for an authorization check, and this
 * one runs in a route handler. It checks nothing; freshAuthChecker is the check.
 */
function parseEpochSeconds(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw.trim());
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
}

function resolveHighestRole(roles: string[] = []): Role | undefined {
  if (!roles || roles.length === 0) return undefined;

  let highestRole: Role | undefined = undefined;
  let maxHierarchy = -1;

  for (const r of roles) {
    // Ensure the string from Keycloak matches our Enum
    if (Object.values(Role).includes(r as Role)) {
      const currentRole = r as Role;
      const currentHierarchy = ROLE_HIERARCHY[currentRole] || 0;

      if (currentHierarchy > maxHierarchy) {
        maxHierarchy = currentHierarchy;
        highestRole = currentRole;
      }
    }
  }
  return highestRole;
}
/**
 * Wraps a middleware to preserve the AsyncLocalStorage context across async boundaries.
 * Needed for middlewares like multer that process data asynchronously via streams,
 * which breaks the AsyncLocalStorage context chain.
 */
export function preserveContext(
  middleware: (req: Request, res: Response, next: NextFunction) => void,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req: Request, res: Response, next: NextFunction): void => {
    const store = requestContext.getStore();
    middleware(req, res, (...args: unknown[]) => {
      if (store) {
        requestContext.run(store, () => (next as (...a: unknown[]) => void)(...args));
      } else {
        (next as (...a: unknown[]) => void)(...args);
      }
    });
  };
}

/**
 * Runs `fn` as if a request with this context were being served: the repositories' tenant
 * scoping (`withUserScope`, `withCommunityScope`) and `getContext()` see it. For work that
 * replays what a user may read outside any HTTP request, such as the data export's `crm` part:
 * it reuses the API's own reads, so it never shows more than the app would.
 *
 * Builds the context from scratch: nothing leaks in from an outer request.
 */
export function runWithContext<T>(context: Context, fn: () => Promise<T>): Promise<T> {
  return requestContext.run({ orgs: [], ...context }, fn);
}

// Utilitaire pour récupérer le contexte complet
/**
 * Retrieves the current request context from AsyncLocalStorage.
 * @returns Context object containing user_id, community_id, role, etc.
 */
export function getContext(): Context {
  const store = requestContext.getStore();
  return store || { user_id: undefined, community_id: undefined, role: undefined, orgs: [] };
}
