import html from "modules/html.js"

import * as Text from "modules/text.js"
import Config from "modules/config.js"

import {
	FilterCategory,
	AgeFilterCategory,
	FormFilterCategory,
	MedicalFilterCategory,

	ColumnCategory,
	FormColumnCategory,
	PersonalDetailsColumnCategory,

	loadFilterValues,
	loadColumnValues,
	sortUsers
} from "modules/userTable.js"


export default async function({user, targetUnit}) {
	await user.requirePermission(targetUnit.PERMISSIONS.ACCESS_MEMBERS)
	
	const archivedUsers = []
	await targetUnit.populate("forms")

	// Create filters
	const filterCategories = [
		new AgeFilterCategory(),
		new FilterCategory({
			name: "Dane użytkownika",
			icon: "user_attributes",
			filters: [
				{
					id: "state",
					name: "Stan użytkownika",
					options: [
						{value: "active", name: "Aktywni"},
						{value: "unconfirmed", name: "Niezatwierdzeni"},
						{value: "archived", name: "Zarchiwizowani"}
					],
					async verify(value) {
						// Load archived users
						if(value != "active") {
							for await(const unit of targetUnit.traverse("subUnits", {includeSelf: true})) {
								await unit.populate("archivedUsers")
								archivedUsers.push(...unit.archivedUsers)
							}
						}
						return value
					},
					callback(targetUser) {
						if(!this.value) return true
						else if(this.value == "archived") return targetUser.archived
						else if(this.value == "unconfirmed") return !targetUser.archived && !targetUser.confirmed
						else if(this.value == "active") return !targetUser.archived && targetUser.confirmed
					}
				}
			]
		}),
		new MedicalFilterCategory(),
		...targetUnit.forms.map(form => new FormFilterCategory(form))
	]

	// Insert org filter
	if(!targetUnit.org) {
		filterCategories[1].filters.push({
			id: "org",
			name: "Organizacja",
			options: Object.entries(Config.orgs).map(([id, org]) => ({value: id, name: org.name})),
			callback(targetUser) {
				return !this.value || targetUser.org == this.value
			}
		})
	}

	// Load filter values
	const filterError = await loadFilterValues(filterCategories, this.routeData)

	// Load users and apply filters
	const users = []
	if(!filterError) {
		// Skip loading in archived mode
		const allUsers = filterCategories[1].filters[0].value == "archived" ?
			archivedUsers :
			await targetUnit.listMembers(true).toArray()

		for(const user of allUsers.unique("id")) {
			let filtered = false
			for(const filter of filterCategories.flatMap(c => c.filters)) {
				if(!await filter.callback(user)) {
					filtered = true
					break
				}
			}
			if(!filtered) users.push(user)
		}
	}

	// Create columns
	const columnCategories = [
		new PersonalDetailsColumnCategory(users),
		new ColumnCategory({
			name: "Jednostki",
			icon: "groups",
			columns: [
				{
					id: "roles",
					name: "Funkcje",
					async process() {
						await users.populate({"roles": "unit"})
					}
				}
			]
		}),
		...targetUnit.forms.map(form => new FormColumnCategory(form))
	]

	// Insert state column
	columnCategories[0].columns.splice(2, 0, {
		id: "state",
		name: "Stan użytkownika",
		default: true,
		value(u) {
			if(u.archived) return "Zarchiwizowany"
			else if(!u.confirmed) return "Niezatwierdzony"
			else return "Aktywny"
		},
		sortable: true
	})

	// Insert org column for units without org
	if(!targetUnit.org) {
		columnCategories[1].columns.push({
			id: "org",
			name: "Organizacja",
			value: u => Config.orgs[u.org]?.name,
			sortable: true
		})
	}

	// Insert unit membership columns
	for(const unitTypeID in Config.units) {
		const unitConfig = Config.units[unitTypeID]
		// Skip unit types which cannot have upper units
		if(unitConfig.maxUpperUnits === 0) continue
		// Skip unit types of greater or equal rank
		if(unitConfig.rank >= targetUnit.config.rank) continue
		// Skip unit types with different department
		if(targetUnit.config.department && unitConfig.department != targetUnit.config.department) continue
		// Find existing columns of same rank and update name
		const existingColumn = columnCategories[1].columns.find(c => c.id == `unit.${unitConfig.rank}`)
		const configTypeName = unitConfig.name.short || unitConfig.name[targetUnit.org] || unitConfig.name.default
		if(existingColumn) {
			if(existingColumn.name.includes(configTypeName)) continue
			existingColumn.name += ` / ${configTypeName}`
		// Create new column
		} else {
			columnCategories[1].columns.push({
				id: `unit.${unitConfig.rank}`,
				name: configTypeName,
				async process() {
					for(const user of users) {
						for await(const unit of user.listUnits(true)) {
							user.$locals.unitMembership ||= {}
							user.$locals.unitMembership[unit.config.rank] ||= []
							if(user.$locals.unitMembership[unit.config.rank].includes(unit)) continue
							user.$locals.unitMembership[unit.config.rank].push(unit)
						}
					}
				},
				value: u => u.$locals.unitMembership?.[unitConfig.rank]?.map(u => u.displayName).join("\n"),
				sortable: true
			})
		}
	}

	// Load column values
	await loadColumnValues(columnCategories, this.routeData)

	// Sort users
	const sort = await sortUsers(users, columnCategories, this.routeData.sort)

	// Calculate editability
	const editable = await user.checkPermission(targetUnit.PERMISSIONS.MANAGE_MEMBERS)

	return html("user/list/page", {
		user,
		targetUnit,
		users,
		filterCategories,
		columnCategories,
		filterError,
		sort,
		editable
	})
}