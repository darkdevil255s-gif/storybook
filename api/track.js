import { handleTrack } from '../server/track-handler.js';

export default {
    fetch(request) {
        return handleTrack(request);
    }
};
