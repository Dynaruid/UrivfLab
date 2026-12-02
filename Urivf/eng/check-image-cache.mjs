// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ImageCache } from '../dist/framework/painting/image-cache.js';
import { ImageConfiguration } from '../dist/framework/painting/image-configuration.js';
import {
  AssetBundleImageKey,
  ExactAssetImage,
  ImageProvider,
  ResizeImage,
  imageCacheFor,
} from '../dist/framework/painting/image-provider.js';
import {
  ImageInfo,
  ImageStreamCompleter,
  ImageStreamListener,
} from '../dist/framework/painting/image-stream.js';
import { ImageService } from '../dist/hosting/images.js';
import { ResourceRegistry } from '../dist/hosting/resources.js';

const timeout = 1_200_000;
class Request extends ImageStreamCompleter {
  retains = 0;
  releases = 0;
  retirements = 0;
  _retainHandle() {
    super._retainHandle();
    this.retains++;
  }
  _releaseHandle() {
    super._releaseHandle();
    this.releases++;
  }
  onDisposed() {
    this.retirements++;
  }
}
const listener = () => new ImageStreamListener((info) => info.dispose(), { onError: () => {} });
function manualImages() {
  const scheduled = new Set();
  const resources = new ResourceRegistry();
  let id = 0;
  let retiredImages = 0;
  const images = new ImageService(
    resources,
    {
      createRgbaFrame: (_bytes, width, height) => ({
        descriptor: { id: 'retry/' + ++id, generation: 1, kind: 'image' },
        width,
        height,
        retire: () => retiredImages++,
      }),
    },
    {
      request(callback) {
        scheduled.add(callback);
        return { dispose: () => scheduled.delete(callback) };
      },
    },
    { now: () => 0 },
  );
  return {
    images,
    advance() {
      const callbacks = [...scheduled];
      scheduled.clear();
      callbacks.forEach((callback) => callback(0));
    },
    setImage(request) {
      request.setImage(new ImageInfo({ image: images.createRgbaImage(new Uint8Array(4), 1, 1) }));
    },
    retired: () => retiredImages,
  };
}

test(
  'retiring a failed image leaves the replacement shared, and every handle retires once',
  { timeout },
  async () => {
    const { images, advance, setImage, retired } = manualImages();
    const cache = imageCacheFor(images);
    const configuration = new ImageConfiguration({ images });
    const requests = [];
    const subscribers = [];
    const bundle = {};
    class Provider extends ImageProvider {
      obtainKey() {
        return new AssetBundleImageKey(bundle, 'retry', 1);
      }
      loadImage() {
        const request = new Request();
        requests.push(request);
        return request;
      }
    }
    const provider = new Provider();
    const key = provider.obtainKey();
    const subscribe = () => {
      const stream = provider.resolve(configuration);
      const watch = listener();
      stream.addListener(watch);
      subscribers.push({ stream, watch });
      return stream.completer;
    };
    const detach = () => {
      for (const { stream, watch } of subscribers.splice(0)) stream.removeListener(watch);
    };
    try {
      const failed = subscribe();
      failed.reportError({ exception: new Error('first load') });
      cache.evict(key);
      const retry = subscribe();
      assert.notEqual(retry, failed);
      advance();
      assert.equal(cache.statusForKey(key).pending, true);
      assert.equal(subscribe(), retry);
      assert.equal(requests.length, 2);
      setImage(retry);
      assert.equal(cache.statusForKey(key).keepAlive, true);
      detach();
      advance();
      assert.equal(failed.retirements, 1);
      assert.equal(cache.evict(key), true);
      const failedAgain = subscribe();
      failedAgain.reportError({ exception: new Error('retry failed') });
      advance();
      assert.ok(cache.statusForKey(key).untracked);
      detach();
      const closing = subscribe();
      closing.reportError({ exception: new Error('closed screen') });
      detach();
      await images.dispose();
      assert.equal(retired(), 1);
      for (const request of requests) {
        assert.equal(request.retirements, 1);
        assert.equal(request.retains, request.releases);
      }
    } finally {
      detach();
      await images.dispose();
    }
  },
);

test(
  'cache buckets preserve collisions, custom equality, LRU order and live entries',
  { timeout },
  async () => {
    const cache = new ImageCache();
    const source = manualImages();
    const provider = new ExactAssetImage('thumbnail'),
      otherBundle = new ExactAssetImage('thumbnail');
    const first = new ImageConfiguration({ bundle: {} });
    const second = new ImageConfiguration({ bundle: {} });
    const key = () => provider.obtainKey(first);
    const resized = () => new ResizeImage(provider, { width: 64 }).obtainKey(first);
    const collision = otherBundle.obtainKey(second);
    const fail = () => assert.fail('already loaded');
    const requests = [];
    const load = () => {
      const request = new Request();
      requests.push(request);
      return request;
    };
    const watch = listener();
    try {
      cache.maximumSize = 2;
      const original = cache.putIfAbsent(key(), load);
      const thumb = cache.putIfAbsent(resized(), load);
      const other = cache.putIfAbsent(collision, load);
      assert.equal(cache.putIfAbsent(key(), fail), original);
      assert.equal(cache.putIfAbsent(resized(), fail), thumb);
      assert.notEqual(original, other);
      original.addListener(watch);
      source.setImage(original);
      source.setImage(thumb);
      assert.equal(cache.putIfAbsent(key(), fail), original);
      source.setImage(other);
      assert.ok(cache.statusForKey(resized()).untracked);
      assert.equal(cache.currentSizeBytes, 8);
      cache.clear();
      assert.equal(cache.currentSizeBytes, 0);
      assert.equal(cache.statusForKey(key()).live, true);
      assert.equal(cache.putIfAbsent(key(), fail), original);
      cache.evict(key());
      original.removeListener(watch);
      assert.ok(cache.statusForKey(key()).untracked);

      const custom = {
        equals: (candidate) =>
          candidate instanceof AssetBundleImageKey && candidate.name === 'thumbnail',
      };
      const request = cache.putIfAbsent(custom, load);
      assert.equal(cache.putIfAbsent(key(), fail), request);
      cache.clear();
      cache.clearLiveImages();
      assert.ok(cache.statusForKey(key()).untracked);
      assert.notEqual(cache.putIfAbsent(key(), load), request);
    } finally {
      cache.dispose();
      await source.images.dispose();
    }
    for (const request of requests) {
      assert.equal(request.retirements, 1);
      assert.equal(request.retains, request.releases);
    }
  },
);
