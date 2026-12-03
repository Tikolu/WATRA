import * as datetime from "datetime"
import * as Text from "modules/text.js"
import * as Phone from "modules/phone.js"
import FormElement from "modules/schemas/form/element.js"
import Config from "modules/config.js"

export class UserFilter {
	static numericOperations = ["equal", "greater", "less"]
	static properties = ["id", "name", "options", "type", "verify", "callback", "default"]
	
	constructor(options={}) {
		for(const key of UserFilter.properties) {
			this[key] = options[key]
		}
		
		if(this.options) this.type = "select"
		if(this.type == "age") {
			this.min = 0
			this.max = 200
		}
		
		this.value = null
	}

	async setValue(value) {
		let valid = true

		if(this.verify) value = await this.verify(value)

		if(this.type == "select" && !this.options.some(o => o.value == value)) valid = false
		else if(this.type == "age") {
			let [operation, age, date] = value.split(",")
			if(!UserFilter.numericOperations.includes(operation)) valid = false
			else if(isNaN(age) || age < this.min || age > this.max) valid = false
			else if(age == 0 && operation == "less") valid = false

			date = new Date(date)
			if(!(date >= MIN_DATE && date <= MAX_DATE)) valid = false

			value = [operation, age, date]
		}
		else if(this.type == "checkbox") {
			if(value != "true") valid = false
		}
		
		if(!valid) throw new Error(`Nieprawidłowa wartość filtra "${this.name}"`)

		this.value = value
	}
}

export class FilterCategory {
	constructor(options={}) {
		this.name = options.name
		this.icon = options.icon
		this.filters = options.filters || []

		this.mapFilters()
	}

	mapFilters() {
		this.filters = this.filters.map(f => {
			if(f instanceof UserFilter) return f
			else return new UserFilter(f)
		})
		return this.filters
	}
}

export class FormFilterCategory extends FilterCategory {
	constructor(form) {
		const formElements = []

		for(const element of form.elements) {
			// Filter out non-choice elements
			if(element.type != "choice") continue

			formElements.push({
				id: `form.${form.id}.value.${element.id}`,
				name: element.text || element.id,
				type: "select",
				options: element.value.options.map(option => ({value: option, name: option})),
				async callback(user) {
					if(!this.value) return true

					// Load all responses
					form.$locals.responses ||= await form.getUserResponses(null)
					for(const response of form.$locals.responses) {
						if(response.user.id != user.id) continue
						const responseElement = response.getElement(element.id)
						if(responseElement === this.value) return true
					}
					return false
				}
			})
		}

		super({
			name: form.displayName,
			icon: "ballot",
			filters: [
				{
					id: `form.${form.id}.response`,
					name: `Odpowiedź`,
					options: [
						{value: "submitted", name: "Wysłana"},
						{value: "required", name: "Oczekiwana"},
						{value: "draft", name: "Wersja robocza"}
					],
					async callback(user) {
						if(!this.value) return true

						// Load all responses
						form.$locals.responses ||= await form.getUserResponses(null)
						const response = form.$locals.responses.find(r => r.user.id == user.id)
						if(this.value == "submitted") {
							return response?.submitted
						} else if(this.value == "draft") {
							return response && !response.submitted
						} else if(this.value == "required") {
							if(!form.config.requireResponse) return false
							if(response) return false
							return form.userFilter(user)
						}
					}
				},
				...formElements
			]
		})
	}
}

export class AgeFilterCategory extends FilterCategory {
	constructor() {
		super({
			name: "Wiek",
			icon: "calendar_month",
			filters: [
				{
					id: "age",
					name: "Wiek",
					type: "age",
					callback(user) {
						if(!this.value) return true

						if(!user.dateOfBirth || this.value[2] < user.dateOfBirth) return false
						const {years} = datetime.difference(user.dateOfBirth, this.value[2])
						if(this.value[0] == "equal") return years == this.value[1]
						else if(this.value[0] == "greater") return years > this.value[1]
						else if(this.value[0] == "less") return years < this.value[1]
					}
				}
			]
		})
	}
}

export class MedicalFilterCategory extends FilterCategory {
	constructor() {
		super({
			name: "Dane medyczne / dietetyczne",
			icon: "medical_information",
			filters: Config.medicalCategories.map(category => ({
				id: `medical.${category.id}`,
				name: category.title,
				type: "checkbox",
				callback(user) {
					if(!this.value) return true
					return user.medical?.entries?.some(m => m.category == category.id)
				}
			}))
		})
	}
}

export class ColumnCategory {
	constructor(options={}) {
		this.name = options.name
		this.icon = options.icon
		this.columns = options.columns || []

		this.mapColumns()
	}

	mapColumns() {
		this.columns = this.columns.map(f => {
			if(f instanceof DataColumn) return f
			else return new DataColumn(f)
		})
		return this.columns
	}
}

export class DataColumn {
	constructor(options={}) {
		this.id = options.id
		this.name = options.name
		this.shortName = options.shortName
		this.default = options.default
		this.value = options.value
		this.process = options.process
		this.sortable = options.sortable || false
		this.selected = false
		this.position = options.position ?? Infinity
		this.template = options.template
	}

	async setSelected(selectedList) {
		if(selectedList.includes(this.id)) this.selected = true
		else if(!selectedList.length && this.default) this.selected = true

		if(this.selected) await this.process?.()
	}
}

export class PersonalDetailsColumnCategory extends ColumnCategory {
	constructor(users, checkPermissions) {
		const process = checkPermissions ?
			async () => {
				for(const user of users) {
					user.$locals.detailsAccess = await checkPermissions(user)
				}
			} : undefined
		
		super({
			name: "Dane osobowe",
			icon: "assignment",
			columns: [
				{
					id: "firstname",
					name: "Imię",
					value: targetUser => targetUser.name.first,
					default: true,
					sortable: true,
					position: 1
				},
				{
					id: "lastname",
					name: "Nazwisko",
					value: targetUser => targetUser.name.last,
					default: true,
					sortable: true,
					position: 2
				},
				{
					id: "dob",
					name: "Data urodzenia",
					value(targetUser) {
						if(checkPermissions && !targetUser.$locals.detailsAccess) return
						if(targetUser.dateOfBirth) {
							return formatDate(targetUser.dateOfBirth)
						}
					},
					process,
					sortable: true
				},
				{
					id: "age",
					name: "Wiek",
					value(targetUser) {
						if(checkPermissions && !targetUser.$locals.detailsAccess) return
						if(targetUser.dateOfBirth) {
							return targetUser.age
						}
					},
					process,
					sortable: true
				},
				{
					id: "phone",
					name: "Numer telefonu",
					value: u => Phone.format(u.phone)
				},
				{
					id: "email",
					name: "Adres e-mail",
					value: u => u.email
				},
				{
					id: "contacts",
					name: "Kontakty alarmowe",
					async process() {
						await users.populate("parents")
					}
				},
				...Config.medicalCategories.map(category => (
					{
						id: category.id,
						process,
						name: category.title,
						template: "medical"
					}
				)),
				{
					id: "image",
					name: "Zdjęcie",
					position: 0
				}
			]
		})
	}
}

export class FormColumnCategory extends ColumnCategory {
	constructor(form) {
		const formElements = []

		for(const element of form.elements) {
			// Filter out non-input elements
			if(!element.config.input) continue

			formElements.push({
				id: `form.${form.id}.value.${element.id}`,
				name: `${form.displayName} - ${element.text || element.id}`,
				shortName: element.text || element.id,
				sortable: true,
				async process() {
					form.$locals.responses ||= await form.getUserResponses(null)
				},
				value(targetUser) {
					const values = []
					for(const response of form.$locals.responses) {
						if(response.user.id != targetUser.id) continue
						const responseElement = response.getElement(element.id)
						if(responseElement) values.push(responseElement)
					}
					return values.join(", ")
				}
			})
		}

		super({
			name: form.displayName,
			icon: "ballot",
			columns: [
				{
					id: `form.${form.id}.response`,
					name: `${form.displayName} - Odpowiedź`,
					shortName: "Stan odpowiedzi",
					async process() {
						form.$locals.responses ||= await form.getUserResponses(null)
					},
					value(targetUser) {
						const response = form.$locals.responses.find(r => r.user.id == targetUser.id)
						if(response?.submitted) {
							return "Wysłana"
						} else if(response) {
							return "Wersja robocza"
						} else if(
							form.config.requireResponse &&
							form.userFilter(targetUser)
						) {
							return "Oczekiwana"
						}
					},
					sortable: true
				},
				...formElements
			]
		})
	}
}

export async function loadFilterValues(filterCategories, routeData) {
	try {
		for(const filter of filterCategories.flatMap(c => c.mapFilters())) {
			if(filter.id in routeData) {
				await filter.setValue(routeData[filter.id])
			} else if(filter.default) {
				await filter.setValue(filter.default)
			}
		}
	} catch(error) {
		console.error(error)
		return error.message
	}
}

export async function loadColumnValues(columnCategories, routeData) {
	const selectedColumns = routeData.columns?.split(",") || []
	for(const column of columnCategories.flatMap(c => c.mapColumns())) {
		await column.setSelected(selectedColumns)
	}
}

export async function sortUsers(users, columnCategories, sort="") {
	// Determine sort order
	let sortDescending = false
	if(sort.startsWith("^")) {
		sortDescending = true
		sort = sort.substring(1)
	}

	// Default to sorting by name
	let sortColumn
	if(sort) sortColumn = columnCategories.flatMap(c => c.columns).find(c => c.sortable && c.id == sort)
	sortColumn ||= new DataColumn({id: "name", value: u => u.displayName})

	// Process column if needed
	if(sortColumn.process) await sortColumn.process()

	users.sort((userA, userB) => {
		// Handle sort order
		let a, b
		if(sortDescending) [a, b] = [userB, userA]
		else [a, b] = [userA, userB]
		
		// Load values from column
		const aValue = sortColumn.value(a)
		const bValue = sortColumn.value(b)

		let comparison

		// Handle empty values
		if(!aValue) comparison = 1
		else if(!bValue) comparison = -1
		
		// Compare string values
		else if(typeof aValue == "string" && typeof bValue == "string") {
			comparison = aValue.localeCompare(bValue, undefined, {numeric: true})

		// Compare numeric values
		} else if(typeof aValue == "number" && typeof bValue == "number") {
			comparison = aValue - bValue
		}

		// Fallback to names
		if(comparison) return comparison
		else return userA.displayName.localeCompare(userB.displayName)
	})

	return {
		column: sortColumn.id,
		descending: sortDescending
	}
}