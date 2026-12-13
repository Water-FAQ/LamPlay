<?php
declare(strict_types=1);

const WORKER = 'https://shikimori.waterfaq.workers.dev';
const ROUTES = '~\A/(?:ping|health|v1/(?:catalog|genres|poster|animes(?:/[1-9][0-9]{0,9}(?:/related)?)?))\z~';

function jsonResponse(int $status, array $data): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    if ($_SERVER['REQUEST_METHOD'] !== 'HEAD') {
        echo json_encode($data);
    }
}

header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, HEAD, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');
header('Access-Control-Expose-Headers: X-Shikimori-Cache, X-Shikimori-Version');
header('X-Content-Type-Options: nosniff');

$method = $_SERVER['REQUEST_METHOD'];
$target = $_SERVER['REQUEST_URI'];
$path = explode('?', $target, 2)[0];

if (strlen($target) > 2048 || preg_match('/[\x00-\x20\x7f#]/', $target)) {
    jsonResponse(400, ['error' => 'INVALID_PARAMETERS']);
    return;
}
if (!preg_match(ROUTES, $path)) {
    jsonResponse(404, ['error' => 'ROUTE_NOT_FOUND']);
    return;
}
if ($method === 'OPTIONS') {
    http_response_code(204);
    return;
}
if ($method !== 'GET' && $method !== 'HEAD') {
    header('Allow: GET, HEAD, OPTIONS');
    jsonResponse(405, ['error' => 'METHOD_NOT_ALLOWED']);
    return;
}
if ($path === '/ping') {
    jsonResponse(200, ['service' => 'shikimori-timeweb']);
    return;
}
if (!function_exists('curl_init')) {
    jsonResponse(503, ['error' => 'CURL_UNAVAILABLE']);
    return;
}

$body = '';
$responseHeaders = [];
$maxBytes = ($path === '/v1/poster' ? 8 : 2) * 1024 * 1024;
$curl = curl_init(WORKER . $target);
curl_setopt_array($curl, [
    CURLOPT_FOLLOWLOCATION => false,
    CURLOPT_CONNECTTIMEOUT_MS => 4000,
    CURLOPT_TIMEOUT_MS => 13000,
    CURLOPT_NOBODY => $method === 'HEAD',
    CURLOPT_ENCODING => '',
    CURLOPT_HEADERFUNCTION => static function ($handle, string $line) use (&$responseHeaders): int {
        $parts = explode(':', $line, 2);
        if (count($parts) === 2) {
            $name = strtolower($parts[0]);
            if (in_array($name, ['content-type', 'x-shikimori-version', 'x-shikimori-cache'], true)) {
                $responseHeaders[$name] = trim($parts[1]);
            }
        }
        return strlen($line);
    },
    CURLOPT_WRITEFUNCTION => static function ($handle, string $chunk) use (&$body, $maxBytes): int {
        if (strlen($body) + strlen($chunk) > $maxBytes) {
            return 0;
        }
        $body .= $chunk;
        return strlen($chunk);
    },
]);
$ok = curl_exec($curl);
$error = curl_errno($curl);
$status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
curl_close($curl);

if ($ok === false || $status < 200 || ($status >= 300 && $status < 400)) {
    $timedOut = $error === CURLE_OPERATION_TIMEDOUT;
    jsonResponse($timedOut ? 504 : 502, ['error' => $timedOut ? 'WORKER_TIMEOUT' : 'WORKER_UNAVAILABLE']);
    return;
}
$contentType = $responseHeaders['content-type'] ?? '';
if (!preg_match('~\A(?:application/json(?:; charset=utf-8)?|image/(?:jpeg|png|webp|avif))\z~i', $contentType)) {
    jsonResponse(502, ['error' => 'WORKER_INVALID_TYPE']);
    return;
}

http_response_code($status);
header('Content-Type: ' . $contentType);
header('Cache-Control: no-store');
foreach (['x-shikimori-version', 'x-shikimori-cache'] as $name) {
    if (isset($responseHeaders[$name]) && preg_match('/\A[\w.-]+\z/', $responseHeaders[$name])) {
        header($name . ': ' . $responseHeaders[$name]);
    }
}
if ($method === 'GET') {
    echo $body;
}
