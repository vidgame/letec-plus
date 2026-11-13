package be.letecplus

import androidx.annotation.DrawableRes
import androidx.annotation.StringRes

internal data class JourneyInstruction(
    val title: String,
    val detail: String,
    @DrawableRes val icon: Int,
    @StringRes val action: Int?,
    val color: Int,
    val urgent: Boolean = false,
)
