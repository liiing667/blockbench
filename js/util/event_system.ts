type EventListener = (data: any) => void;
type Deletable = {
	delete(): void
}

const plugin_owner_symbol = Symbol('blockbench_plugin_owner');

export class EventSystem {
	events: Record<string, EventListener[]>
	/**
	 * Set while plugin code is executing, so event listeners registered through
	 * the API can be removed again when the plugin is unloaded or rolls back a
	 * failed update.
	 */
	static current_owner: string | undefined

	constructor() {
		this.events = {};
	}
	dispatchEvent(event_name: string, data: any): any {
		var list = this.events[event_name];
		if (!list) return;
		let return_value: any;
		// A single faulty extension listener must not prevent the remaining
		// listeners from receiving the event.
		for (let callback of list.slice()) {
			if (typeof callback !== 'function') continue;
			try {
				return_value = callback(data) ?? return_value;
			} catch (err) {
				console.error(`Error in "${event_name}" event listener:`, err);
			}
		}
		return return_value;
	}
	on(event_name: string, cb: EventListener): Deletable {
		if (typeof cb !== 'function') {
			console.warn(cb, 'is not a function!');
			return;
		}
		let owner = EventSystem.current_owner
			|| (typeof Plugins != 'undefined' ? Plugins.currently_loading : '');
		if (owner) {
			try {
				Object.defineProperty(cb, plugin_owner_symbol, {
					value: owner,
					configurable: true,
				});
			} catch (err) {}
		}
		if (event_name.includes(' ')) {
			let event_names = event_name.split(' ');
			for (let name of event_names) {
				if (!this.events[name]) {
					this.events[name] = [];
				}
				this.events[name].safePush(cb);
			}
			return {
				delete: () => {
					for (let name of event_names) {
						this.events[name].remove(cb);
					}
				}
			}

		} else {
			if (!this.events[event_name]) {
				this.events[event_name] = [];
			}
			this.events[event_name].safePush(cb);
			return {
				delete: () => {
					this.events[event_name].remove(cb);
				}
			}
		}
	}
	once(event_name: string, cb: EventListener): Deletable {
		if (typeof cb !== 'function') {
			console.warn(cb, 'is not a function!');
			return;
		}
		let listener = (data) => {
			this.removeListener(event_name, listener);
			cb(data);
		}
		return this.on(event_name, listener);
	}
	addListener(event_name: string, cb: EventListener) {
		return this.on(event_name, cb);
	}
	removeListener(event_name: string, cb: EventListener) {
		if (event_name.includes(' ')) {
			let event_names = event_name.split(' ');
			for (let name of event_names) {
				if (this.events[name]) this.events[name].remove(cb);
			}

		} else if (this.events[event_name]) {
			this.events[event_name].remove(cb);
		}
	}
	/**
	 * Remove all listeners that were registered by a specific plugin.
	 * Host listeners are left untouched.
	 */
	static removeOwnedListeners(target: {events: Record<string, EventListener[]>}, owner: string): number {
		if (!target?.events) return 0;
		let removed = 0;
		for (let event_name in target.events) {
			let list = target.events[event_name];
			if (!(list instanceof Array)) continue;
			let remaining = list.filter(callback => {
				let owned = callback && callback[plugin_owner_symbol] === owner;
				if (owned) removed++;
				return !owned;
			});
			target.events[event_name] = remaining;
		}
		return removed;
	}
	static getListenerOwner(callback: EventListener): string | undefined {
		return callback && callback[plugin_owner_symbol];
	}
}
const global = {
	EventSystem
};
declare global {
	const EventSystem: typeof global.EventSystem
	type EventSystem = import('./event_system').EventSystem
}
Object.assign(window, global);
