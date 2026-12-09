import {
  createCryptoWorkerHandler,
  type CryptoWorkerRequest,
  type WorkerLikeScope,
} from '../../lib/shared-crypto';

const workerScope = self as unknown as WorkerLikeScope;
const handler = createCryptoWorkerHandler();

workerScope.onmessage = async (event: MessageEvent<CryptoWorkerRequest>) => {
  const { response, transfer } = await handler(event.data);
  if (transfer) {
    workerScope.postMessage(response, transfer);
  } else {
    workerScope.postMessage(response);
  }
};
