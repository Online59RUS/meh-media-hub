import { collectVk } from './collect-vk.mjs';

const token = process.env.VK_SERVICE_TOKEN?.trim();
if (!token) {
  console.error('Set the VK_SERVICE_TOKEN secret before running this workflow.');
  process.exitCode = 1;
} else {
  try {
    const count = await collectVk('data', token);
    console.log('Linked VK publications collected: ' + count);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const safe = /^(Invalid or duplicate VK publication link in publications\.json|(wall\.getById|video\.get): (HTTP \d{3}|VK API error (\d+|unknown)|invalid VK response)|VK (wall|clip) -?\d+_\d+: (requested post missing from response|no publication date returned|no counters returned))$/;
    console.error(safe.test(message) ? message : 'VK collection failed before producing an analytics file.');
    process.exitCode = 1;
  }
}
