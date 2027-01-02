// A channel to the service of the board that lasts. When the service ends, for example with an error, its channels close;
// opening one again starts the service again.

import { t } from "./i18n.js";

const RECONNECT_CODES = new Set(["service-exited", "channel-closed"]);
const MAX_ATTEMPTS = 5;
const FIRST_WAIT = 1000; // milliseconds; twice as long after every attempt

const wait = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));

export class ServiceChannel {
    /** `open`: the message that opens it. `onOpen`: also after every reconnect; `onLost`: it is gone, with the reason when it stays so. */
    constructor(open, { onMessage, onOpen = () => {}, onLost }) {
        Object.assign(this, { open, onMessage, onOpen, onLost });
        this.channel = null;
        this.connecting = null;
    }

    /** One connection at a time, however many ask for it. */
    connect() {
        if (this.channel) return Promise.resolve();
        this.connecting ??= this.tryConnect().finally(() => (this.connecting = null));
        return this.connecting;
    }

    async tryConnect() {
        for (let attempt = 1; ; attempt++) {
            try {
                return this.use(await window.persephone.service.openChannel(this.open));
            } catch (error) {
                if (attempt === MAX_ATTEMPTS) return this.onLost(error.message || t("error.generic"));
                await wait(FIRST_WAIT * 2 ** attempt);
            }
        }
    }

    use(channel) {
        this.channel = channel;
        channel.onMessage((message) => this.onMessage(message));
        channel.onClose(async (reason) => {
            if (this.channel !== channel) return;
            this.channel = null;
            if (!RECONNECT_CODES.has(reason?.code)) return this.onLost(reason?.message || t("error.generic"));
            this.onLost();
            await wait(FIRST_WAIT);
            await this.connect();
        });
        this.onOpen();
    }

    async send(message) {
        await this.connect();
        this.channel?.send(message);
    }

    close() {
        const { channel } = this;
        this.channel = null;
        channel?.close();
    }
}
