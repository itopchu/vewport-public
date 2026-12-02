import awssig4 from './vendor/nginx-s3-gateway/awssig4.js';

// Only server environment supplies an origin or credentials. Client headers,
// query parameters and object names cannot choose a host, bucket or S3 action.
const region = process.env.STORAGE_REGION || 'us-east-1';
const bucket = process.env.STORAGE_BUCKET;
const endpoint = process.env.STORAGE_ENDPOINT || 'https://s3.' + region + '.amazonaws.com';
const parsed = /^(https?):\/\/(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(?::([0-9]{1,5}))?\/?$/.exec(endpoint);
const rawStyle = process.env.STORAGE_FORCE_PATH_STYLE;
const pathStyle = rawStyle === undefined || rawStyle === '' ? process.env.STORAGE_DRIVER === 'minio' : rawStyle === 'true';
const credentials = { accessKeyId: process.env.STORAGE_ACCESS_KEY, secretAccessKey: process.env.STORAGE_SECRET_KEY,
    sessionToken: process.env.STORAGE_SESSION_TOKEN || undefined };
if (!parsed || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket || '')
    || !/^[a-z0-9-]+$/.test(region) || (rawStyle && rawStyle !== 'true' && rawStyle !== 'false')
    || !credentials.accessKeyId || !credentials.secretAccessKey
    || /[\r\n\x00]/.test(credentials.accessKeyId + credentials.secretAccessKey + (credentials.sessionToken || ''))
    || (process.env.MEDIA_URL_SECRET || '').length < 32
    || (parsed && parsed[3] && (Number(parsed[3]) < 1 || Number(parsed[3]) > 65535))) {
    throw new Error('Invalid private media origin configuration');
}
const hostname = parsed[2].toLowerCase(), port = parsed[3] ? ':' + parsed[3] : '';
if (!pathStyle && (hostname[0] === '[' || /^[0-9.]+$/.test(hostname) || hostname === 'localhost')) {
    throw new Error('An IP or localhost storage origin requires explicit path-style addressing');
}
const originName = (pathStyle ? '' : bucket + '.') + hostname;
const originHost = originName + port;
const baseOrigin = parsed[1] + '://' + hostname + port;
const tokenOrigin = parsed[1] + '://' + originHost;
const keyPrefix = pathStyle ? '/' + bucket + '/' : '/';

function encodeKey(key) {
    return key.split('/').map(value => encodeURIComponent(value).replace(/[!'()*]/g,
        character => '%' + character.charCodeAt(0).toString(16).toUpperCase())).join('/');
}
function objectUri(r) { return keyPrefix + encodeKey(r.variables.mkey); }
function signedHeaders(r) {
    if (r.method !== 'GET' && r.method !== 'HEAD') throw new Error('Private media origin permits reads only');
    // js_set caches this JSON variable for the request. The three outgoing
    // headers therefore share one timestamp, including across a second boundary.
    return JSON.stringify(awssig4.signRequestV4(r, new Date(), region, 's3', r.method,
        objectUri(r), '', originHost, '', credentials));
}
function authorization(r) { return JSON.parse(r.variables.s3_signed_headers).authHeader; }
function amzDate(r) { return JSON.parse(r.variables.s3_signed_headers).amzDatetime; }
function payloadHash(r) { return JSON.parse(r.variables.s3_signed_headers).payloadHash; }
function bucketReadDenied(r) {
    if (r.method !== 'GET' && r.method !== 'HEAD') return '0';
    const key = r.uri.slice(bucket.length + 2);
    return /^org\/[A-Za-z0-9_-]+\/widget-plugins\//.test(key)
        && !/^org\/[A-Za-z0-9_-]+\/widget-plugins\/[^/]+\/bundle\.zip$/.test(key) ? '1' : '0';
}
function mediaSecret() { return process.env.MEDIA_URL_SECRET; }
function host() { return originHost; }
function serverName() { return originName; }
function origin() { return tokenOrigin; }
function bucketOrigin() { return baseOrigin; }
function style() { return pathStyle ? '1' : '0'; }
function sessionToken() { return credentials.sessionToken || ''; }

export default { objectUri, signedHeaders, authorization, amzDate, payloadHash,
    bucketReadDenied, mediaSecret, host, serverName, origin, bucketOrigin, style, sessionToken };
