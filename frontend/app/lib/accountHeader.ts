/**
 * Request header naming the account a page is showing, and the code of the 409
 * a route answers when the session belongs to another one. See
 * requireRouteUser() in ./routeAuth.
 */
export const ACCOUNT_HEADER = "x-pokefin-account";
export const ACCOUNT_CHANGED_CODE = "accountChanged";
